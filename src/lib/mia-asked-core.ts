/**
 * Já se perguntou isto à Mia no grupo? (Emanuel, 23/12/2026: «eu não vou saber se já perguntei, tu é que tens de fazer essa
 * validação».) Ele e a Laura também escrevem à mão no grupo. Quem compara, pelo sentido, é o Claude
 * (whatsapp_mia_check_pending e whatsapp_mia_check_save); aqui só se decide o que tem de esperar por essa comparação.
 */
import { createHash } from "node:crypto";
import { plainText } from "@/lib/cs-case-search";

const HOUR = 3_600_000;
/** Um pedido nunca conferido compara-se também com o que se escreveu antes de ele ser criado. */
export const ASKED_LOOKBACK_MS = 72 * HOUR;
/** Até onde se vai buscar a conversa. */
export const ASKED_WINDOW_MS = 14 * 24 * HOUR;
/** Uma mensagem à espera de ser conferida há mais do que isto é uma falha. */
export const ASKED_LATE_MS = HOUR;

export const ASKED_WAIT = "A conferir se ainda faz sentido.";

/**
 * O que pode mudar um pedido por enviar. Sem kind: mensagem do nosso lado no grupo da Mia. mia: escrita por ela.
 * rastreio, caso: mudança na PrimeFlow ou no caso, já escolhida para este pedido (mia-review-core.ts).
 * texto: lembrete com um texto que ninguém conferiu com o português. prova: falta uma prova ou o texto diz o que não deve (mia-proof-core.ts). seenAt: quando a app a recebeu.
 */
export type GroupMessage = { id: string; msgId: string; at: Date; seenAt: Date | null; from: string; text: string; kind?: "mia" | "rastreio" | "caso" | "texto" | "prova" };

export type AskedCheck = { until?: Date | null; at?: Date | null; hash?: string | null; proof?: { hash: string; kinds: string[]; note: string; by: string; at: Date } | null } | null | undefined;

export type AskedItem = {
  /** "m:<id>" (cs_mia_messages) ou "f:<id>" (whatsapp_outbox). */
  key: string;
  text: string;
  textPt: string;
  /** Pedido já enviado que volta como lembrete. */
  reminder: boolean;
  /** Desde quando está à espera: criação ou, num lembrete, a hora em que passou a dever sair. */
  readyAt: Date;
  /** Num lembrete, o último envio. Tudo o que se escreveu até aí já conta como dito. */
  sentAt: Date | null;
  createdAt: Date;
  /** Mensagens do grupo que levaram este mesmo pedido. */
  carriedBy: string[];
  check: AskedCheck;
  /** Lembrete com um seguimento próprio: o português guardado pode ainda ser o da pergunta original. */
  followUp?: boolean;
};

const list = (text: string, re: RegExp) => [...new Set([...text.matchAll(re)].map((m) => m[1]))];

/** De que fala o texto: encomendas, rastreios e, sem nenhum dos dois, os produtos. */
export function subjects(raw: unknown): { orders: string[]; tracking: string[]; products: string[] } {
  const text = plainText(raw);
  const orders = [...new Set([...list(text, /#\s?(\d{3,6})\b/g), ...list(text, /\b(\d{4,6})-[A-Z]\b/g)])];
  const tracking = list(text.replace(/https?:\/\/\S+/g, " "), /\b((?=[A-Z0-9]*\d{6})[A-Z0-9]{10,})\b/g);
  return { orders, tracking, products: orders.length || tracking.length ? [] : list(text, /\/products\/([a-z0-9-]+)/gi) };
}

/** A mensagem do grupo fala do mesmo? À mão escreve-se muitas vezes a encomenda sem «#». */
export function sameSubject(item: ReturnType<typeof subjects>, group: string): boolean {
  if (item.orders.some((n) => new RegExp(`(?<![\\dA-Za-z])${n}(?!\\d)`).test(group))) return true;
  return [...item.tracking, ...item.products].some((s) => group.includes(s));
}

/** Impressão do que segue para a Mia e do que se lê em português: se mudar, a conferência deixa de valer. */
export function askedHash(i: { text: string; textPt: string }): string {
  return createHash("sha256").update(JSON.stringify([i.text, i.textPt])).digest("hex").slice(0, 16);
}

const ms = (d: Date | null | undefined) => (d ? new Date(d).getTime() : 0);

/** O que se escreveu sobre o mesmo assunto, ou mudou, e que ainda ninguém comparou com este pedido. */
export function uncompared(i: AskedItem, group: GroupMessage[]): GroupMessage[] {
  const about = subjects(i.text);
  const valid = i.check?.until && i.check.hash === askedHash(i) ? i.check : null;
  const found = group.filter((m) => {
    // O que a Mia disse e o que mudou antes de o pedido existir já foi tido em conta por quem o escreveu.
    const base = i.sentAt ? ms(i.sentAt) : ms(i.createdAt) - (m.kind ? 0 : ASKED_LOOKBACK_MS);
    if ((m.msgId && i.carriedBy.includes(m.msgId)) || ms(m.at) <= base) return false;
    // Uma mensagem escrita antes da conferência mas só lida depois (telemóvel sem rede) também conta.
    const compared = valid && ms(m.at) <= ms(valid.until) && !(m.seenAt && ms(m.seenAt) > ms(valid.at));
    return !compared && (m.kind === "rastreio" || m.kind === "caso" || sameSubject(about, m.text));
  });
  if (i.followUp && !valid) found.push({ id: "texto", msgId: "", at: i.readyAt, seenAt: null, from: "App", kind: "texto", text: "O português pode ser o da pergunta original e não o do lembrete." });
  return found;
}

/** Desde quando está segurada: já devia poder seguir e já se conhecia a mensagem do grupo. */
export function heldSince(i: AskedItem, blocking: GroupMessage[]): Date {
  return new Date(Math.max(ms(i.readyAt), Math.min(...blocking.map((m) => ms(m.seenAt ?? m.at)))));
}

/** O que falta perguntar não pode trazer encomendas que não estavam no pedido. */
export function newOrders(before: string, after: string): string[] {
  const had = new Set(subjects(before).orders);
  return subjects(after).orders.filter((n) => !had.has(n));
}

/** Num pedido da fila de que só se perguntou uma parte: os ligados cuja encomenda já não está no texto ficaram perguntados. */
export function droppedFrom(rest: string, linked: { id: string; text: string }[]): string[] {
  const left = subjects(rest);
  return linked.filter((l) => {
    const s = subjects(l.text);
    return s.orders.length > 0 && !s.orders.some((n) => left.orders.includes(n));
  }).map((l) => l.id);
}

/** O estado em que ficou ao ser retirado ainda é o atual? */
export function canRestore(key: string, result: string | null | undefined, status: string, before: string | undefined): boolean {
  if (result === "retirado" || result === "respondido") return status === (key.startsWith("f:") ? "cancelada" : "respondida");
  if (result === "em_parte" || result === "corrigido") return key.startsWith("f:") ? status === "por_aprovar" : status === before;
  return result === "ja_perguntado" && status === "enviada";
}
