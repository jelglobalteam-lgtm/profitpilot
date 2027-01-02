"use client";

import { useState, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { Banknote, MessageCircleQuestion, Package, type LucideIcon } from "lucide-react";
import type { OutboxView } from "@/lib/whatsapp-outbox";
import { readableMentions } from "@/lib/primeflow-group-core";
import { sharedOrders } from "@/lib/cs-mia-batch";
import { buildJoint, repeatedOrders, type JointItem, type OpenPoint } from "@/lib/mia-joint-message";
import { amountConfirmed, eur, quoteGaps, scanMiaCost } from "@/lib/cost-guard-core";
import { CostBox, MaybeCost, TypedAmount } from "@/components/cost-confirm";
import { isServerWritten } from "@/lib/whatsapp-outbox-limits";
import { HelpTip } from "@/components/help-tip";
import { approveJointAction, decideOutboxAction } from "./whatsapp-send-actions";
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
  aprovada: { label: "Aprovada, por enviar", tone: "text-accent" },
  a_enviar: { label: "A enviar", tone: "text-accent" },
  enviada: { label: "Enviada", tone: "text-muted-foreground" },
  por_confirmar: { label: "Por confirmar: veja no grupo se saiu antes de reenviar", tone: "text-negative" },
  falhou: { label: "Falhou", tone: "text-negative" },
  cancelada: { label: "Cancelada", tone: "text-muted-foreground" },
};
const KIND: Record<string, string> = { lembrete: "Lembrete de tarefas", tarefa: "Tarefa criada", colecao: "Contagem da coleção", envio_junto: "Enviar partes juntas", lista_diaria: "Lista diária" };

const CATEGORY: Record<string, string> = { dinheiro: "Dinheiro", reembolso: "Reembolso", reclamacao: "Reclamação", operacional: "Operacional" };
export const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

type ActionResult = { ok?: boolean; error?: string };

/**
 * Corre uma ação e confirma-a logo no próprio cartão. Sem useTransition: a página nova chega com a resposta, mas às
 * vezes o navegador só a mostra na interação seguinte, e o botão ficava preso com a aprovação já gravada.
 * `key` muda quando o cartão passa a mostrar outra coisa: a confirmação antiga deixa de contar.
 */
export function useDecision(key: string) {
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

const APPROVED = "Aprovada. Sai na próxima leitura (até 15 minutos), salvo se aparecer aqui que está à espera.";

export function Done({ text }: { text: string }) {
  return <p role="status" className="rounded-md bg-accent/10 px-2 py-2 text-sm font-medium">{text}</p>;
}

export const PRIMARY = "min-h-11 rounded-lg bg-accent px-4 py-2 text-sm font-medium text-accent-foreground disabled:opacity-50";
export const SECONDARY = "min-h-11 rounded-lg border border-border px-4 py-2 text-sm font-medium disabled:opacity-50";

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

/** O que mudou num pedido desde que foi escrito: quem aprova pode não ter visto a conversa (Emanuel, 24/12/2026). */
export type MiaChange = { key: string; orders: string[]; reason: string; at: string };

function ChangesNote({ changes }: { changes: MiaChange[] }) {
  if (changes.length === 0) return null;
  return (
    <div className="rounded-md bg-accent/10 px-2 py-1 text-xs">
      <p className="font-medium">{changes.length === 1 ? "Este texto foi corrigido" : "Estes textos foram corrigidos"}</p>
      <ul className="space-y-1">
        {changes.map((c) => (
          <li key={c.key}>
            {c.orders.length > 0 && <span className="font-medium">{c.orders.map((n) => `#${n}`).join(", ")}: </span>}
            {c.reason} <span className="text-muted-foreground">({when(c.at)})</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** O pedido passou o travão das perguntas repetidas: o que se viu na cotação, ou porque foi libertado. */
export type MiaProof = { key: string; orders: string[]; note: string };

function ProofsNote({ proofs }: { proofs: MiaProof[] }) {
  if (proofs.length === 0) return null;
  return (
    <div className="rounded-md bg-accent/10 px-2 py-1 text-xs">
      <p className="font-medium">Já conferido antes de perguntar</p>
      {proofs.map((p) => (
        <p key={p.key} className="whitespace-pre-line break-words">
          {p.orders.length > 0 && <span className="font-medium">{p.orders.map((n) => `#${n}`).join(", ")}: </span>}
          {p.note}
        </p>
      ))}
    </div>
  );
}

export type MiaMessageKind = "dinheiro" | "perguntas" | "envio";
const LOOK: Record<MiaMessageKind, { title: string; hint: string; icon: LucideIcon; box: string; head: string; badge: string }> = {
  dinheiro: {
    title: "Dinheiro ou reclamação",
    hint: "Pode envolver custos, reembolsos ou reclamações. Leia antes de aprovar.",
    icon: Banknote,
    box: "border-warning",
    head: "border-warning bg-warning/20",
    badge: "bg-warning text-black",
  },
  perguntas: {
    title: "Perguntas do dia a dia",
    hint: "Rastreios, entregas, medidas e outros pedidos simples.",
    icon: MessageCircleQuestion,
    box: "border-accent/60",
    head: "border-accent/60 bg-accent/10",
    badge: "bg-accent text-accent-foreground",
  },
  envio: {
    title: "Envio de encomendas",
    hint: "Escrita pela app, com hora limite.",
    icon: Package,
    box: "border-muted-foreground/60",
    head: "border-muted-foreground/60 bg-muted-foreground/10",
    badge: "bg-foreground text-background",
  },
};
/** Lugar da mensagem na lista por aprovar. Cada uma é um envio separado, com o seu sim. */
export type MiaMessagePlace = { kind: MiaMessageKind; n: number; total: number };

/** Moldura de uma mensagem por aprovar: cor, símbolo e título próprios, para se distinguirem sem ler o texto. */
function MessageFrame({ place, children }: { place: MiaMessagePlace; children: ReactNode }) {
  const look = LOOK[place.kind];
  const Icon = look.icon;
  return (
    <li className={`overflow-hidden rounded-xl border-2 bg-surface text-sm ${look.box}`}>
      <div className={`flex items-center gap-3 border-b-2 p-3 ${look.head}`}>
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full ${look.badge}`}>
          <Icon className="h-5 w-5" aria-hidden />
        </span>
        <div className="min-w-0">
          {place.total > 1 && <p className="text-xs font-medium">Mensagem {place.n} de {place.total}</p>}
          <h3 className="text-base font-semibold">{look.title}</h3>
          <p className="text-xs text-muted-foreground">{look.hint}</p>
        </div>
      </div>
      <div className="space-y-2 p-3">{children}</div>
    </li>
  );
}

const FROM: Record<JointItem["from"], string> = { fila: "pedido na conversa", rascunho: "preparado pelas rotinas", lembrete: "lembrete" };

/** Um pedido da mensagem única: pode ficar de fora desta vez; os da fila também se podem cancelar. */
function JointRow({ item, checked, disabled, onToggle }: { item: JointItem; checked: boolean; disabled: boolean; onToggle: () => void }) {
  const { busy, run, error, done } = useDecision(item.key);
  return (
    <li className="border-b border-border py-1 last:border-b-0">
      <label className="flex min-h-11 items-center gap-2">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={checked} disabled={disabled || busy} onChange={onToggle} />
        <span className="min-w-0">
          <span className="line-clamp-2">{item.pt || item.en}</span>
          <span className="text-muted-foreground">{item.points ? `${item.points} pontos · ` : ""}{FROM[item.from]}</span>
        </span>
      </label>
      {item.from === "fila" && (
        <div className="flex flex-wrap items-start justify-between gap-2 pl-7">
          {item.reason && (
            <details className="min-w-0 flex-1 text-muted-foreground">
              <summary className="cursor-pointer py-2">Porquê este pedido</summary>
              <p>{item.reason}</p>
            </details>
          )}
          {done ? (
            <Done text={done} />
          ) : (
            <button
              type="button"
              disabled={disabled || busy}
              onClick={() => run(() => decideOutboxAction({ id: item.id, approve: false }), "Cancelado. Não segue para a Mia.")}
              className="min-h-11 rounded-lg border border-border px-3 text-xs font-medium disabled:opacity-50"
            >
              Cancelar este pedido
            </button>
          )}
        </div>
      )}
      {error && <p role="alert" className="text-negative">{error}</p>}
    </li>
  );
}

/** Uma mensagem que junta vários pedidos por enviar, com um só sim. */
export function MiaJointCard({ send, items, unsent, place, changes = [], proofs = [] }: { send: MiaWhatsAppSend; items: JointItem[]; unsent: string[]; place: MiaMessagePlace; changes?: MiaChange[]; proofs?: MiaProof[] }) {
  const [out, setOut] = useState<ReadonlySet<string>>(new Set());
  const chosen = items.filter((i) => !out.has(i.key));
  const { keys, text, textPt, left } = buildJoint(chosen);
  const { busy, run, error, done } = useDecision(text);
  const toggle = (key: string) => setOut((o) => new Set(o.has(key) ? [...o].filter((x) => x !== key) : [...o, key]));
  const repeated = repeatedOrders(chosen);
  const maybe = scanMiaCost(text, textPt).maybe;
  // A confirmação vale para o texto que se viu: se a lista mudar, volta a ser pedida.
  const [seenText, setSeenText] = useState("");
  const seen = maybe.length === 0 || seenText === text;
  return (
    <MessageFrame place={place}>
      <p className="text-xs text-muted-foreground">
        {keys.length === 1 ? "1 pedido" : `${keys.length} pedidos numa só mensagem`}
      </p>
      {maybe.length > 0 && !done && <MaybeCost sentences={maybe} checked={seen} disabled={busy || !send.canApprove} onChange={(v) => setSeenText(v ? text : "")} />}
      {items.length > 1 && !done && (
        <details className="rounded-md border border-border p-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">{items.some((i) => i.from === "fila") ? "Deixar algum pedido de fora ou cancelar" : "Deixar algum pedido de fora"}</summary>
          <ul className="mt-1">
            {items.map((i) => (
              <JointRow key={i.key} item={i} checked={!out.has(i.key)} disabled={busy || !send.canApprove} onToggle={() => toggle(i.key)} />
            ))}
          </ul>
          <p className="text-muted-foreground">Os que tirar não seguem agora e continuam nesta lista.</p>
        </details>
      )}
      {repeated.length > 0 && (
        <p className="rounded-md bg-warning/10 px-2 py-1 text-xs">
          <span className="font-medium">Atenção:</span> {repeated.map((n) => `#${n}`).join(", ")} {repeated.length === 1 ? "está" : "estão"} em mais de
          um ponto. Confirme que não pede o mesmo duas vezes.
        </p>
      )}
      <ChangesNote changes={changes.filter((c) => keys.includes(c.key))} />
      <ProofsNote proofs={proofs.filter((p) => keys.includes(p.key))} />
      <SharedOrdersNote orders={sharedOrders(text, unsent)} />
      {text ? <WaText text={textPt} /> : <p className="text-muted-foreground">Nenhum pedido escolhido.</p>}
      {text && <OriginalText text={text} />}
      {left > 0 && (
        <p className="text-xs text-muted-foreground">
          {left === 1 ? "Mais 1 pedido não cabe" : `Mais ${left} pedidos não cabem`} nesta mensagem. {left === 1 ? "Aparece" : "Aparecem"} aqui a seguir, para aprovar à parte.
        </p>
      )}
      {done && <Done text={done} />}
      {!done && text && send.available && send.canApprove && (
        <button type="button" disabled={busy || !seen} onClick={() => run(() => approveJointAction({ keys, text, textPt, confirm: { seen: maybe.length > 0 } }), APPROVED)} className={PRIMARY}>
          {busy ? "A aprovar…" : "Aprovar e enviar"}
        </button>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </MessageFrame>
  );
}

/** Uma mensagem da fila do WhatsApp para a Mia ou para a PrimeFlow, com os botões que o estado permite. */
export function MiaOutboxCard({ send, message: o, shared = [], open = [], place, changes = [], proofs = [] }: { send: Pick<MiaWhatsAppSend, "canApprove">; message: OutboxView; shared?: string[]; open?: OpenPoint[]; place?: MiaMessagePlace; changes?: MiaChange[]; proofs?: MiaProof[] }) {
  const { busy, run, error, done } = useDecision(o.status);
  const waits = o.status === "aprovada" && Boolean(o.error);
  const st = waits ? { label: "Aprovada, à espera", tone: "text-accent" } : (STATUS[o.status] ?? { label: o.status, tone: "" });
  const pending = o.status === "por_aprovar" || o.status === "falhou";
  const scan = isServerWritten(o.kind) || !pending ? { accepts: [], maybe: [] } : scanMiaCost(o.text, o.textPt);
  const [typed, setTyped] = useState("");
  const [seen, setSeen] = useState(false);
  const blocked = o.cost ? !amountConfirmed(typed, o.cost.maxEur) : scan.accepts.length > 0 || (scan.maybe.length > 0 && !seen);
  const decide = (approve: boolean) => run(() => decideOutboxAction({ id: o.id, approve, confirm: { amount: typed, seen } }), approve ? APPROVED : `Cancelada. Não segue para a ${o.destino === "primeflow" ? "PrimeFlow" : "Mia"}.`);
  const named = Object.values(o.mentionNames);
  const body = (
    <>
      <p className="text-xs text-muted-foreground">
        {o.status !== "por_aprovar" && <span className={`font-medium ${st.tone}`}>{st.label} · </span>}
        {KIND[o.kind] ?? CATEGORY[o.category] ?? o.category}
        {o.requestedBy ? ` · pedida por ${o.requestedBy}` : ""} · {when(o.createdAt)}
        {o.approvedHow === "politica" ? " · seguiu sem sim (regra)" : ""}
        {o.sentAt ? ` · enviada a ${when(o.sentAt)}` : ""}
      </p>
      {o.cost && (
        <CostBox amount={o.cost.maxEur} title={pending && o.cost.quote ? "Vai pagar, no máximo" : "Custo máximo autorizado"}>
          <p className="text-sm">
            {o.cost.what} · {o.cost.orders.map((n) => `#${n}`).join(", ")}
          </p>
          {o.cost.quote && (
            <p className="text-sm">
              O que escreveu a {when(o.cost.saidAt)}: &laquo;{o.cost.quote}&raquo;
            </p>
          )}
          {o.cost.app && (
            <p className="text-sm">
              Autorizado na app a {when(o.cost.app.at)}, com a conta partilhada. O cliente pagou na {o.cost.app.payment}.
            </p>
          )}
          {o.cost.quote && quoteGaps(o.cost) && <p className="text-sm font-medium text-negative">{quoteGaps(o.cost)}</p>}
        </CostBox>
      )}
      {!o.cost && scan.accepts.length > 0 && (
        <p className="rounded-lg border-2 border-negative bg-negative/10 p-3 text-sm">
          <span className="font-semibold text-negative">Aceita um custo sem a sua autorização, e não pode seguir:</span> &laquo;{scan.accepts[0]}&raquo;
        </p>
      )}
      {!o.cost && scan.accepts.length === 0 && scan.maybe.length > 0 && !done && (
        <MaybeCost sentences={scan.maybe} checked={seen} onChange={setSeen} disabled={busy || !send.canApprove} />
      )}
      {o.approvalQuote && (
        <p className="rounded-md bg-accent/10 px-2 py-1 text-xs break-words">
          <span className="font-medium">Aprovada por palavras na conversa:</span> &laquo;{o.approvalQuote}&raquo;
          {o.approvalSaidAt ? ` · ${when(o.approvalSaidAt)}` : ""}
        </p>
      )}
      <ChangesNote changes={changes} />
      <ProofsNote proofs={proofs} />
      <SharedOrdersNote orders={shared} />
      {o.destino === "primeflow" && (
        <p className="text-xs">
          <span className="font-medium">Identifica:</span> {named.length ? named.map((n) => `@${n}`).join(", ") : "pessoa sem nome conhecido na app"}
        </p>
      )}
      <WaText text={readableMentions(o.textPt || o.text, o.mentionNames)} />
      {o.textPt && <OriginalText text={o.text} />}
      {open.length > 0 && (
        <p className="text-xs font-medium text-warning">
          A Mia ainda não falou de {open.map((p) => `${p.orders.map((n) => `#${n}`).join(", ")}${p.n ? ` (ponto ${p.n})` : ""}`).join(", ")}.
        </p>
      )}
      {(o.reason || (o.status === "por_aprovar" && o.why)) && (
        <details className="text-xs text-muted-foreground">
          <summary className="cursor-pointer font-medium">Porquê esta mensagem</summary>
          {o.reason && <p className="mt-1">{o.reason}</p>}
          {o.status === "por_aprovar" && o.why && <p className="mt-1">Precisa do seu sim porque {o.why}.</p>}
        </details>
      )}
      {o.error && <p className={`text-xs ${waits ? "text-muted-foreground" : "text-negative"}`}>{o.error}</p>}
      {done && <Done text={done} />}
      {!done && send.canApprove && ["por_aprovar", "falhou", "por_confirmar", "aprovada"].includes(o.status) && (
        <div className="flex flex-wrap items-end gap-2">
          {pending && o.cost && (
            <div className="w-full">
              <TypedAmount label={`Para autorizar, escreva o valor: ${eur(o.cost.maxEur)}`} value={typed} onChange={setTyped} disabled={busy} />
            </div>
          )}
          {pending && (o.cost || scan.accepts.length === 0) && (
            <button type="button" disabled={busy || blocked} onClick={() => decide(true)} className={PRIMARY}>
              {o.status === "falhou" ? "Tentar outra vez" : o.cost ? `Autorizar ${eur(o.cost.maxEur)} e enviar` : "Aprovar e enviar"}
            </button>
          )}
          <button type="button" disabled={busy} onClick={() => decide(false)} className={SECONDARY}>
            Cancelar
          </button>
        </div>
      )}
      {error && <p role="alert" className="text-sm text-negative">{error}</p>}
    </>
  );
  if (place) return <MessageFrame place={place}>{body}</MessageFrame>;
  return <li className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">{body}</li>;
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
