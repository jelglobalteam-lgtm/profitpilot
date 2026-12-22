"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import type { OutboxView } from "@/lib/whatsapp-outbox";
import { buildMiaBatch, sharedOrders, type MiaBatchPlan } from "@/lib/cs-mia-batch";
import { HelpTip } from "@/components/help-tip";
import { approveMiaBatchWhatsAppAction, decideOutboxAction } from "./whatsapp-send-actions";
import { setSendPolicyAction } from "../whatsapp/actions";

export type MiaWhatsAppSend = {
  /** Grupo da Mia escolhido em Operação > WhatsApp e ponte ligada. */
  available: boolean;
  /** Só o proprietário aprova. */
  canApprove: boolean;
  policy: string;
  outbox: OutboxView[];
};

/** Texto com o negrito do WhatsApp (*texto*) mostrado a negrito, como a Mia o vai ver. */
export function WaText({ text, className = "" }: { text: string; className?: string }) {
  const parts = text.split(/(\*[^*\n]+\*)/g);
  return (
    <p className={`whitespace-pre-wrap break-words [overflow-wrap:anywhere] ${className}`}>
      {parts.map((p, i) => (/^\*[^*\n]+\*$/.test(p) ? <strong key={i}>{p.slice(1, -1)}</strong> : <span key={i}>{p}</span>))}
    </p>
  );
}

/** Original em inglês, que abre e fecha (como nos emails). É o que segue para a Mia. */
export function OriginalText({ text, label = "Texto original (inglês, é o que segue para a Mia)" }: { text: string; label?: string }) {
  return (
    <details className="rounded-md border border-border p-2 text-xs">
      <summary className="cursor-pointer font-medium text-muted-foreground">{label}</summary>
      <WaText text={text} className="mt-1" />
    </details>
  );
}

const STATUS: Record<string, { label: string; tone: string }> = {
  por_aprovar: { label: "À espera do seu sim", tone: "text-warning" },
  aprovada: { label: "Aprovada, sai na próxima leitura (até 15 min)", tone: "text-accent" },
  a_enviar: { label: "A enviar", tone: "text-accent" },
  enviada: { label: "Enviada", tone: "text-muted-foreground" },
  por_confirmar: { label: "Por confirmar: veja no grupo se saiu antes de reenviar", tone: "text-negative" },
  falhou: { label: "Falhou", tone: "text-negative" },
  cancelada: { label: "Cancelada", tone: "text-muted-foreground" },
};
const KIND: Record<string, string> = { lembrete: "Lembrete de tarefas", tarefa: "Tarefa criada", colecao: "Contagem da coleção", envio_junto: "Enviar partes juntas" };

const CATEGORY: Record<string, string> = { dinheiro: "Dinheiro", reembolso: "Reembolso", reclamacao: "Reclamação", operacional: "Operacional" };
const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

type ActionResult = { ok?: boolean; error?: string };

/**
 * Corre uma ação e confirma-a logo no próprio cartão. Sem useTransition: a página nova chega com a resposta, mas às
 * vezes o navegador só a mostra na interação seguinte, e o botão ficava preso com a aprovação já gravada.
 * `key` muda quando o cartão passa a mostrar outra coisa: a confirmação antiga deixa de contar.
 */
function useDecision(key: string) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ key: string; error?: string; done?: string } | null>(null);
  const run = async (action: () => Promise<ActionResult>, done: string) => {
    setBusy(true);
    let r: ActionResult;
    try {
      r = await action();
    } catch {
      r = { error: "Sem resposta da app. Atualize a página para ver se ficou gravado, antes de tentar outra vez." };
    }
    setResult(r.error ? { key, error: r.error } : { key, done });
    setBusy(false);
    router.refresh();
    // O segundo pedido faz aparecer a página nova quando o primeiro fica à espera de uma interação.
    setTimeout(() => router.refresh(), 700);
  };
  // O erro fica à vista mesmo depois de o texto mudar: é ele que explica porque não seguiu.
  return { busy, run, error: result?.error ?? null, done: result?.key === key ? (result.done ?? null) : null };
}

const APPROVED = "Aprovada. Sai na próxima leitura (até 15 minutos).";

function Done({ text }: { text: string }) {
  return <p role="status" className="rounded-md bg-accent/10 px-2 py-2 text-sm font-medium">{text}</p>;
}

const PRIMARY = "min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50";
const SECONDARY = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-medium disabled:opacity-50";

/** Aviso de que a mesma encomenda está noutra mensagem ainda por enviar. */
function SharedOrdersNote({ orders }: { orders: string[] }) {
  if (orders.length === 0) return null;
  return (
    <p className="rounded-md bg-warning/10 px-2 py-1 text-xs">
      <span className="font-medium">Atenção:</span> {orders.map((n) => `#${n}`).join(", ")} também {orders.length === 1 ? "está" : "estão"} noutra
      mensagem por enviar. Confirme que não pede o mesmo duas vezes.
    </p>
  );
}

/** Cartão da mensagem que junta os pedidos preparados pelas rotinas (ainda fora da fila do WhatsApp). */
export function MiaBatchCard({ send, plan, unsent }: { send: MiaWhatsAppSend; plan: Pick<MiaBatchPlan, "fresh" | "reminders">; unsent: string[] }) {
  const all = [...plan.fresh, ...plan.reminders];
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const { ids, text, textPt, left } = buildMiaBatch(plan, new Set(all.filter((m) => !out.has(m.id)).map((m) => m.id)));
  const { busy, run, error, done } = useDecision(text);
  const toggle = (id: string) => setOut((o) => new Set(o.has(id) ? [...o].filter((x) => x !== id) : [...o, id]));
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="text-xs text-muted-foreground">
        {ids.length === 1 ? "1 pedido preparado" : `${ids.length} pedidos preparados, numa só mensagem`} · pelas rotinas
      </p>
      {all.length > 1 && !done && (
        <details className="rounded-md border border-border p-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">Deixar algum pedido de fora</summary>
          <div className="mt-1">
            {all.map((m) => (
              <label key={m.id} className="flex min-h-11 items-center gap-2">
                <input type="checkbox" className="h-5 w-5 shrink-0" checked={!out.has(m.id)} disabled={busy} onChange={() => toggle(m.id)} />
                <span className="line-clamp-2">{m.textPt || m.textEn}</span>
              </label>
            ))}
            <p className="text-muted-foreground">Os que tirar não seguem agora e continuam nesta lista.</p>
          </div>
        </details>
      )}
      <SharedOrdersNote orders={sharedOrders(text, unsent)} />
      {text ? <WaText text={textPt || text} /> : <p className="text-muted-foreground">Nenhum pedido escolhido.</p>}
      {textPt && <OriginalText text={text} />}
      {left > 0 && (
        <p className="text-xs text-muted-foreground">
          {left === 1 ? "Mais 1 pedido não cabe" : `Mais ${left} pedidos não cabem`} nesta mensagem. {left === 1 ? "Aparece" : "Aparecem"} aqui a seguir, para aprovar à parte.
        </p>
      )}
      {done && <Done text={done} />}
      {!done && text && send.available && send.canApprove && (
        <button
          type="button"
          disabled={busy}
          onClick={() => run(() => approveMiaBatchWhatsAppAction({ ids, text, textPt: textPt || text }), APPROVED)}
          className={PRIMARY}
        >
          {busy ? "A aprovar..." : "Aprovar e enviar"}
        </button>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </li>
  );
}

/** Uma mensagem da fila do WhatsApp para a Mia, com os botões que o estado permite. */
export function MiaOutboxCard({ send, message: o, shared = [] }: { send: MiaWhatsAppSend; message: OutboxView; shared?: string[] }) {
  const { busy, run, error, done } = useDecision(o.status);
  const st = STATUS[o.status] ?? { label: o.status, tone: "" };
  const decide = (approve: boolean) => run(() => decideOutboxAction({ id: o.id, approve }), approve ? APPROVED : "Cancelada. Não segue para a Mia.");
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="text-xs text-muted-foreground">
        {o.status !== "por_aprovar" && <span className={`font-medium ${st.tone}`}>{st.label} · </span>}
        {KIND[o.kind] ?? CATEGORY[o.category] ?? o.category}
        {o.requestedBy ? ` · pedida por ${o.requestedBy}` : ""} · {when(o.createdAt)}
        {o.approvedHow === "politica" ? " · seguiu sem sim (regra)" : ""}
        {o.sentAt ? ` · enviada a ${when(o.sentAt)}` : ""}
      </p>
      {o.approvalQuote && (
        <p className="rounded-md bg-accent/10 px-2 py-1 text-xs break-words">
          <span className="font-medium">Aprovada por palavras na conversa:</span> &laquo;{o.approvalQuote}&raquo;
          {o.approvalSaidAt ? ` · ${when(o.approvalSaidAt)}` : ""}
        </p>
      )}
      <SharedOrdersNote orders={shared} />
      <WaText text={o.textPt || o.text} />
      {o.textPt && <OriginalText text={o.text} />}
      {(o.reason || (o.status === "por_aprovar" && o.why)) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">Porquê esta mensagem</summary>
          {o.reason && <p className="mt-1">{o.reason}</p>}
          {o.status === "por_aprovar" && o.why && <p className="mt-1">Precisa do seu sim porque {o.why}.</p>}
        </details>
      )}
      {o.error && <p className="text-xs text-negative">{o.error}</p>}
      {done && <Done text={done} />}
      {!done && send.canApprove && ["por_aprovar", "falhou", "por_confirmar", "aprovada"].includes(o.status) && (
        <div className="flex flex-wrap gap-2">
          {(o.status === "por_aprovar" || o.status === "falhou") && (
            <button type="button" disabled={busy} onClick={() => decide(true)} className={PRIMARY}>
              {o.status === "falhou" ? "Tentar outra vez" : "Aprovar e enviar"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => decide(false)} className={SECONDARY}>
            Cancelar
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </li>
  );
}

/** Que mensagens para a Mia precisam do sim do Emanuel. */
export function MiaPolicySelect({ send }: { send: MiaWhatsAppSend }) {
  const { busy, run, error } = useDecision(send.policy);
  return (
    <div className="space-y-1 text-sm">
      <label className="flex flex-col gap-1 sm:flex-row sm:items-center sm:gap-2">
        <span className="text-muted-foreground">
          Precisa do seu sim:
          <HelpTip label="Regra de envio para a Mia">
            &laquo;Todas as mensagens&raquo;: nada sai sem o seu sim, exceto
            o pedido para enviar juntas as partes de uma encomenda, que sai sempre sozinho. &laquo;Só dinheiro, reembolsos e reclamações&raquo;: as
            mensagens do dia a dia (por exemplo pedir um rastreio) saem sozinhas; o resto e a 1.ª mensagem
            esperam pelo seu sim. No total saem sozinhas até 3 por dia.
          </HelpTip>
        </span>
        <select
          value={send.policy}
          disabled={!send.canApprove || busy}
          onChange={(e) => run(() => setSendPolicyAction(e.target.value), "")}
          className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm disabled:opacity-60"
          aria-label="Regra de envio para a Mia"
        >
          <option value="tudo_com_sim">Todas as mensagens</option>
          <option value="sensiveis_com_sim">Só dinheiro, reembolsos e reclamações</option>
        </select>
      </label>
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </div>
  );
}
