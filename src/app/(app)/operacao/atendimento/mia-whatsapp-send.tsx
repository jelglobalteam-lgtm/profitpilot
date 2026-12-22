"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { OutboxView } from "@/lib/whatsapp-outbox";
import { HelpTip } from "@/components/help-tip";
import { previewParts } from "@/lib/whatsapp-preview";
import { approveMiaBatchWhatsAppAction, decideOutboxAction } from "./whatsapp-send-actions";
import { setSendPolicyAction } from "../whatsapp/actions";

export type MiaWhatsAppSend = {
  /** Grupo da Mia escolhido em Operação > WhatsApp e ponte ligada. */
  available: boolean;
  /** Só o proprietário aprova. */
  canApprove: boolean;
  policy: string;
  outbox: OutboxView[];
  /** Últimas mensagens da conversa com a Mia, com a tradução quando já existe. */
  chat: MiaChatLine[];
};

export type MiaChatLine = { id: string; at: string; from: "mia" | "emanuel"; text: string; textPt: string };

/** Original em inglês, que abre e fecha (como nos emails). É o que segue para a Mia. */
export function OriginalText({ text, label = "Texto original (inglês, é o que segue para a Mia)" }: { text: string; label?: string }) {
  return (
    <details className="rounded-md border border-border p-2 text-xs">
      <summary className="cursor-pointer font-medium text-muted-foreground">{label}</summary>
      <p className="mt-1 whitespace-pre-wrap">{text}</p>
    </details>
  );
}

/** Conversa do grupo da Mia em português; o original abre e fecha. Sem tradução, mostra o original e di-lo. */
export function MiaChatView({ chat }: { chat: MiaChatLine[] }) {
  if (!chat.length) return null;
  return (
    <div className="max-h-[32rem] space-y-2 overflow-y-auto rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">Últimas mensagens do grupo</p>
      {chat.map((m) => (
        <div key={m.id} className={`space-y-1 rounded-md p-2 ${m.from === "mia" ? "bg-background" : "bg-accent/10"}`}>
          <p className="text-xs text-muted-foreground">
            {m.from === "mia" ? "Grupo" : "JEL"} · {when(m.at)}
            {!m.textPt && " · tradução por fazer"}
          </p>
          <p className="whitespace-pre-wrap">{m.textPt || m.text}</p>
          {m.textPt && <OriginalText text={m.text} label="Texto original" />}
        </div>
      ))}
    </div>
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

/** Pré-visualização como aparece no WhatsApp: balão verde, menções a azul com o nome, links sublinhados. */
export function WhatsAppBubble({ text, names }: { text: string; names: Record<string, string> }) {
  return (
    <div className="flex justify-end">
      <div className="max-w-[85%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm bg-[#d9fdd3] px-3 py-2 text-[13px] leading-snug text-[#111b21] shadow-sm dark:bg-[#005c4b] dark:text-[#e9edef]">
        {previewParts(text, names).map((p, i) =>
          p.kind === "mention" ? (
            <span key={i} className="font-medium text-[#027eb5] dark:text-[#53bdeb]">
              {p.text}
            </span>
          ) : p.kind === "link" ? (
            <span key={i} className="break-all text-[#027eb5] underline dark:text-[#53bdeb]">
              {p.text}
            </span>
          ) : (
            <span key={i}>{p.text}</span>
          ),
        )}
      </div>
    </div>
  );
}

const CATEGORY: Record<string, string> = { dinheiro: "Dinheiro", reembolso: "Reembolso", reclamacao: "Reclamação", operacional: "Operacional" };
const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

/** Botão "Aprovar e enviar pelo WhatsApp" da mensagem junta. */
export function MiaWhatsAppApprove({ send, ids, text, textPt }: { send: MiaWhatsAppSend; ids: string[]; text: string; textPt: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const router = useRouter();
  if (!send.available || !send.canApprove || !text) return null;
  const queued = send.outbox.some((o) => o.text === text.trim() && ["aprovada", "a_enviar", "por_aprovar"].includes(o.status));
  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={pending || queued}
        onClick={() =>
          start(async () => {
            const r = await approveMiaBatchWhatsAppAction({ ids, text, textPt: textPt || text });
            setMsg(r.error ?? "Aprovada. Sai pelo WhatsApp na próxima leitura (até 15 min).");
            router.refresh();
          })
        }
        className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
      >
        {queued ? "Já está na fila do WhatsApp" : "Aprovar e enviar pelo WhatsApp"}
      </button>
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}

/** Fila de mensagens do WhatsApp para o grupo da Mia: o que espera o sim, o que saiu e o que falhou. */
export function MiaWhatsAppQueue({ send }: { send: MiaWhatsAppSend }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  if (!send.available) {
    return (
      <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">
        Envio pelo WhatsApp desligado: escolha o grupo da Mia em Operação, WhatsApp.
      </p>
    );
  }
  const decide = (id: string, approve: boolean) =>
    start(async () => {
      const r = await decideOutboxAction({ id, approve });
      setError(r.error ?? null);
      router.refresh();
    });
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">
        Mensagens para a Mia pelo WhatsApp
        <HelpTip label="Mensagens para a Mia">
          Tudo o que a app vai escrever no grupo da Mia passa por aqui e é o único sítio onde se aprova. Lê em português o que
          vai sair e porque precisa do seu sim; em &laquo;Texto original&raquo; vê a mensagem em inglês tal como o grupo a vai
          ver. Depois do sim, sai na leitura seguinte (até 15 minutos). As mensagens para o grupo da equipa não precisam
          de aprovação e aparecem em Operação &gt; WhatsApp.
        </HelpTip>
      </p>
      <label className="flex flex-col gap-1 text-xs sm:flex-row sm:items-center sm:gap-2">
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
          disabled={!send.canApprove || pending}
          onChange={(e) =>
            start(async () => {
              const r = await setSendPolicyAction(e.target.value);
              setError(r.error ?? null);
              router.refresh();
            })
          }
          className="rounded-lg border border-border bg-background px-2 py-1.5 text-sm disabled:opacity-60"
          aria-label="Regra de envio para a Mia"
        >
          <option value="tudo_com_sim">Todas as mensagens</option>
          <option value="sensiveis_com_sim">Só dinheiro, reembolsos e reclamações</option>
        </select>
      </label>
      {send.outbox.length === 0 && <p className="text-muted-foreground">Ainda nada pedido.</p>}
      {send.outbox.map((o) => {
        const st = STATUS[o.status] ?? { label: o.status, tone: "" };
        return (
          <div key={o.id} className="space-y-1 border-t border-border pt-2 first:border-t-0 first:pt-0">
            <p className="text-xs">
              <span className={`font-medium ${st.tone}`}>{st.label}</span>
              <span className="text-muted-foreground">
                {o.destino === "equipa" ? " · Grupo da equipa" : ""} · {KIND[o.kind] ?? CATEGORY[o.category] ?? o.category} · pedida por {o.requestedBy || "?"} a {when(o.createdAt)}
                {o.approvedHow === "politica" ? " · seguiu sem sim (regra)" : ""}
                {o.sentAt ? ` · enviada a ${when(o.sentAt)}` : ""}
              </span>
            </p>
            {o.status === "por_aprovar" && o.why && (
              <p className="rounded-md bg-warning/10 px-2 py-1 text-xs">
                <span className="font-medium">Precisa do seu sim porque</span> {o.why}.
              </p>
            )}
            {o.reason && <p className="text-xs text-muted-foreground">Para quê: {o.reason}</p>}
            {o.destino === "equipa" ? (
              // Mensagens para a equipa já estão em português: mostra-se logo como saem no WhatsApp.
              <div className="rounded-md bg-[#efeae2] p-2 dark:bg-[#0b141a]">
                <WhatsAppBubble text={o.text} names={o.mentionNames} />
              </div>
            ) : (
              <>
                <p className="whitespace-pre-wrap">{o.textPt || o.text}</p>
                {/* Um só bloco para o original: o texto em inglês tal como sai no WhatsApp. */}
                <details className="text-xs">
                  <summary className="cursor-pointer font-medium text-muted-foreground">Texto original (inglês), como sai no WhatsApp</summary>
                  <div className="mt-1 rounded-md bg-[#efeae2] p-2 dark:bg-[#0b141a]">
                    <WhatsAppBubble text={o.text} names={o.mentionNames} />
                  </div>
                </details>
              </>
            )}
            {o.error && <p className="text-xs text-negative">{o.error}</p>}
            {send.canApprove && ["por_aprovar", "falhou", "por_confirmar", "aprovada"].includes(o.status) && (
              <div className="flex gap-2">
                {(o.status === "por_aprovar" || o.status === "falhou") && (
                  <button type="button" disabled={pending} onClick={() => decide(o.id, true)} className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-accent-foreground disabled:opacity-50">
                    {o.status === "falhou" ? "Tentar outra vez" : "Aprovar e enviar"}
                  </button>
                )}
                <button type="button" disabled={pending} onClick={() => decide(o.id, false)} className="rounded-lg border border-border px-3 py-1 text-xs font-medium disabled:opacity-50">
                  Cancelar
                </button>
              </div>
            )}
          </div>
        );
      })}
      {error && <p className="text-xs text-negative">{error}</p>}
    </div>
  );
}
