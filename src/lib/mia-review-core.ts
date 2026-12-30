/**
 * O pedido à Mia ainda faz sentido? (Emanuel, 24/12/2026: «sempre que as coisas deixam de fazer sentido a mensagem à mia
 * deve ser revista», porque quem aprova pode não ter visto a conversa.) A app não interpreta: segura o pedido quando a Mia
 * escreve sobre ele, quando muda o rastreio ou o caso, e o Claude revê-o (whatsapp_mia_check_pending e _save).
 */
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import { sameSubject, subjects, type GroupMessage } from "@/lib/mia-asked-core";

export type CitedOrder = { store: CsStoreKey; order: string; /** Letras das partes citadas; vazio = a encomenda toda. */ parts: string[] };

/** Encomendas de que o texto fala, com a loja. Sem loja escrita não se procura: o mesmo número existe em várias. */
export function citedOrders(text: string): CitedOrder[] {
  const labels = (Object.entries(CS_STORE_LABEL) as [CsStoreKey, string][]).flatMap(([store, label]) => [...text.matchAll(new RegExp(label.replace(/[&]/g, "\\$&"), "gi"))].map((m) => ({ store, at: m.index })));
  if (!labels.length) return [];
  const only = new Set(labels.map((l) => l.store)).size === 1 ? labels[0].store : null;
  return subjects(text).orders.flatMap((order) => {
    const at = text.search(new RegExp(`(?<!\\d)${order}(?!\\d)`));
    const store = only ?? labels.filter((l) => l.at > at).sort((a, b) => a.at - b.at)[0]?.store;
    if (!store) return [];
    // Uma menção sem letra fala da encomenda toda.
    const mentions = [...text.matchAll(new RegExp(`(?<!\\d)${order}(?!\\d)(?:-([A-Z])\\b)?`, "g"))].map((m) => m[1] ?? "");
    return [{ store, order, parts: mentions.includes("") ? [] : [...new Set(mentions)] }];
  });
}

/** Lojas de que o texto fala, pelo nome. */
export const shopsIn = (text: string): CsStoreKey[] => (Object.entries(CS_STORE_LABEL) as [CsStoreKey, string][]).filter(([, label]) => text.toLowerCase().includes(label.toLowerCase())).map(([store]) => store);

export type TrackedPart = { number: string; state: string; before: string; changedAt: Date | null };
export type TrackedOrder = { store: string; order: string; parts: TrackedPart[] };

/** Junta uma leitura nova da PrimeFlow à anterior. A primeira leitura é o ponto de partida: não conta como mudança. */
export function mergeTracking(prev: TrackedOrder | undefined, read: { store: string; order: string; parts: { number: string; state: string }[] }, now: Date): TrackedOrder {
  const had = new Map((prev?.parts ?? []).map((p) => [p.number, p]));
  return {
    store: read.store,
    order: read.order,
    parts: read.parts.map(({ number, state }) => {
      const p = had.get(number);
      if (p && p.state === state) return { number, state, before: p.before, changedAt: p.changedAt };
      return { number, state, before: p?.state ?? "", changedAt: prev ? now : null };
    }),
  };
}

/** Esta parte (#1001-A-1) é das que o texto cita? */
export const partCited = (number: string, c: CitedOrder) => !c.parts.length || c.parts.some((l) => number.replace(/^#/, "").startsWith(`${c.order}-${l}`));

/** Mudanças no rastreio ou no estado das partes de que o pedido fala. */
export function trackingChanges(text: string, tracked: TrackedOrder[]): GroupMessage[] {
  return citedOrders(text).flatMap((c) =>
    (tracked.find((t) => t.store === c.store && t.order === c.order)?.parts ?? [])
      .filter((p) => p.changedAt && partCited(p.number, c))
      .map((p) => ({
        id: `rastreio:${p.number}`,
        msgId: "",
        at: p.changedAt as Date,
        seenAt: p.changedAt,
        from: "PrimeFlow",
        kind: "rastreio" as const,
        text: p.before ? `${p.number}: era «${p.before}», agora «${p.state}»` : `${p.number}: parte nova, «${p.state}»`,
      })),
  );
}

export type CaseFacts = { id: string; status: string; updatedAt: Date | null; lastCustomerEmailAt: Date | null };

export function caseChanges(c: CaseFacts): GroupMessage[] {
  const row = (id: string, at: Date, text: string): GroupMessage => ({ id: `caso:${c.id}:${id}`, msgId: "", at, seenAt: null, from: "Caso", kind: "caso", text });
  return [
    ...(c.lastCustomerEmailAt ? [row("cliente", c.lastCustomerEmailAt, "O cliente voltou a escrever.")] : []),
    ...(c.status === "resolvido" && c.updatedAt ? [row("resolvido", c.updatedAt, "O caso foi dado como resolvido.")] : []),
  ];
}

/** As faturas dela citam muitas encomendas e não respondem a nada. */
export const isMiaInvoice = (text: string) => /Invoice Number\s*:/i.test(text);

/** A resposta fala de todas as encomendas do pedido? Se faltar alguma, o pedido não se fecha sozinho. */
export function coversAll(ask: string, reply: string): boolean {
  return subjects(ask).orders.every((n) => sameSubject({ orders: [n], tracking: [], products: [] }, reply));
}

const WHAT: Record<NonNullable<GroupMessage["kind"]>, string> = {
  mia: "A Mia escreveu sobre isto depois de o pedido ser preparado",
  rastreio: "O rastreio ou o estado mudou na PrimeFlow",
  caso: "O caso do cliente mudou",
  texto: "O texto do lembrete mudou e falta conferir a tradução",
  prova: "Falta uma prova",
};

/** Porque está à espera, numa frase para quem aprova. */
export function heldReason(blocking: GroupMessage[]): string {
  // Cada travão tem a sua própria razão escrita.
  const why = [...new Set(blocking.map((b) => (b.kind === "prova" ? b.text : b.kind ? WHAT[b.kind] : "Já se escreveu no grupo sobre esta encomenda")))];
  return why.join(". ") + (why.length ? "." : "");
}

export type QuestionFacts = { orderNumber: string; /** A pergunta ou, sem ela, a resposta proposta. */ question: string; /** Quando foi escrita ou conferida pela última vez. */ since: Date | null; decision: string };
export type MiaNews = { at: string; /** Quando a app leu a primeira por conferir: mensagens novas não recomeçam a contagem. */ readAt: string; from: string; text: string };

/** As linhas de uma resposta sobre várias encomendas que dizem respeito a esta. */
export function aboutOrder(text: string, orders: string[]): string {
  const about = { orders, tracking: [], products: [] };
  const out: string[] = [];
  let on = false;
  for (const line of text.split("\n")) {
    if (sameSubject(about, line)) on = true;
    else if (!line.trim() || subjects(line).orders.length) on = false;
    if (on) out.push(line.trim());
  }
  return (out.join("\n") || text).slice(0, 600);
}

/** Última vez que a validação leu esta proposta contra os dados e a conversa da Mia. Uma hora no futuro está errada e não conta. */
export function lastChecked(timeline: { at?: Date | string | null; summary?: unknown; text?: unknown }[], now: Date): Date | null {
  const at = timeline
    .filter((e) => /^\s*Proposta (revista|conferida) pelo chefe/i.test(String(e.summary || e.text || "")))
    .map((e) => (e.at ? new Date(e.at).getTime() : NaN))
    .filter((t) => t <= now.getTime());
  return at.length ? new Date(Math.max(...at)) : null;
}

/** A última mensagem da Mia sobre a encomenda, se chegou (ou só foi lida) depois de a pergunta ser escrita: a pergunta pode já não estar certa. */
export function miaAfterQuestion(c: QuestionFacts, mia: GroupMessage[]): MiaNews | null {
  const orders = c.orderNumber.match(/\d{3,}/g) ?? [];
  if (!c.question.trim() || c.decision || !c.since || !orders.length) return null;
  const after = mia.filter((m) => Math.max(m.at.getTime(), m.seenAt?.getTime() ?? 0) > (c.since as Date).getTime() && sameSubject({ orders, tracking: [], products: [] }, m.text));
  const last = after.at(-1);
  const readAt = Math.min(...after.map((m) => Math.max(m.at.getTime(), m.seenAt?.getTime() ?? 0)));
  return last ? { at: last.at.toISOString(), readAt: new Date(readAt).toISOString(), from: last.from, text: aboutOrder(last.text, orders) } : null;
}
