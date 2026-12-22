import type { Part } from "@/lib/primeflow/core";
import { classifyOutbox } from "@/lib/whatsapp-outbox-core";

/**
 * Pedido à Mia para segurar uma parte e enviar a encomenda toda junta: a única mensagem à Mia que sai sem o sim
 * do Emanuel (decisão dele, 22/12/2026 09:54).
 *
 * Quem pede só indica as encomendas. O texto é escrito aqui, com frases fixas, e só depois de os dados da PrimeFlow
 * confirmarem que há mesmo partes por juntar. Assim nada mais (cobranças, reclamações, texto livre) passa por esta via.
 */

/** Encomendas por mensagem. */
export const SHIP_TOGETHER_MAX_ORDERS = 6;

/** Estados da PrimeFlow em que a parte ainda não saiu do armazém. Um estado desconhecido recusa o pedido. */
const NOT_SHIPPED = new Set(["not quoted", "processing", "on hold", "address error", "waiting for tracking update"]);
const CANCELLED = /^cancell?ed$/i;

export type ShipTogetherOrder = {
  /** Número da encomenda, só dígitos. */
  number: string;
  /** Encomenda e situação das partes: o mesmo pedido não se repete enquanto a situação for a mesma. */
  key: string;
  en: string;
  pt: string;
};

type Group = { letter: string; paid: boolean; quoted: boolean; tracking: string[]; item: string };

const join = (xs: string[], and: string) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${and} ${xs[xs.length - 1]}`);

/** Nome do artigo numa linha, sem sinais estranhos; vazio se tiver palavras sensíveis. */
function cleanItem(item: string): string {
  const t = item.replace(/[^\p{L}\p{N} |/,.'’-]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100).trim();
  return classifyOutbox(t) === "operacional" ? t : "";
}

/** Confirma pelas partes da PrimeFlow que o pedido faz sentido e escreve-o. Na dúvida, recusa. */
export function planShipTogether(
  input: { store: string; storeLabel: string; number: string; complete: boolean },
  all: Part[],
): { ok: true; order: ShipTogetherOrder } | { ok: false; error: string } {
  const n = input.number;
  const no = (why: string) => ({ ok: false as const, error: `#${n}: ${why}` });
  if (!input.complete) return no("a PrimeFlow não devolveu todas as partes.");
  const parts = all.filter((p) => !CANCELLED.test(p.status));
  const by = new Map<string, Group>();
  for (const p of parts) {
    const m = /^(\d+)-([A-Z]+)(?:-\d+)?$/.exec(p.number);
    if (!m || m[1] !== n) return no(`parte com número inesperado (${p.number}).`);
    if (!NOT_SHIPPED.has(p.status.toLowerCase()) || p.shippedOn) return no(`a parte ${n}-${m[2]} já saiu ou não se pode segurar (estado ${p.status || "desconhecido"}).`);
    if (p.refunded) return no(`a parte ${n}-${m[2]} tem um estorno.`);
    const g = by.get(m[2]) ?? { letter: m[2], paid: true, quoted: true, tracking: [], item: cleanItem(p.item) };
    g.paid &&= p.paid;
    g.quoted &&= p.quote > 0;
    if (p.tracking && !g.tracking.includes(p.tracking)) g.tracking.push(p.tracking);
    by.set(m[2], g);
  }
  const groups = [...by.values()].sort((a, b) => a.letter.localeCompare(b.letter));
  if (groups.length < 2) return no("não tem duas partes por enviar.");
  const paid = groups.filter((g) => g.paid);
  const waiting = groups.filter((g) => !g.paid);
  if (!paid.length) return no("nenhuma parte está paga, não há nada para segurar.");
  const labels = [...new Set(groups.flatMap((g) => g.tracking))];
  if (!waiting.length && labels.length === 1 && groups.every((g) => g.tracking.length)) return no("as partes já têm o mesmo rastreio.");

  const id = (g: Group) => `${n}-${g.letter}`;
  const named = (g: Group) => `${id(g)}${g.item ? ` (${g.item})` : ""}`;
  const tracking = labels.length && labels.every((t) => /^[A-Z0-9]{6,40}$/i.test(t)) ? labels.join(", ") : "";
  const headEn = `Order #${n} (${input.storeLabel})${tracking ? `, tracking ${tracking}` : ""}.`;
  const headPt = `Encomenda #${n} (${input.storeLabel})${tracking ? `, rastreio ${tracking}` : ""}.`;
  let en: string;
  let pt: string;
  if (waiting.length) {
    const quoted = waiting.every((g) => g.quoted);
    const one = waiting.length === 1;
    en =
      `${one ? "Part" : "Parts"} ${join(waiting.map(named), "and")} ${one ? "is" : "are"} still waiting for ${quoted ? "payment" : "the quotation and payment"}. ` +
      `Please hold ${join(paid.map(named), "and")} and ship all parts together in one parcel once ${join(waiting.map(id), "and")} ${one ? "is" : "are"} paid.`;
    pt =
      `${one ? "A parte" : "As partes"} ${join(waiting.map(named), "e")} ainda ${one ? "espera" : "esperam"} ${quoted ? "o pagamento" : "a cotação e o pagamento"}. ` +
      `Segure ${join(paid.map(named), "e")} e envie todas as partes juntas num só pacote quando ${join(waiting.map(id), "e")} ${one ? "estiver paga" : "estiverem pagas"}.`;
  } else {
    en = `All parts are paid. Please ship ${join(groups.map(named), "and")} together in one parcel under one tracking number.`;
    pt = `Todas as partes estão pagas. Envie ${join(groups.map(named), "e")} juntas num só pacote, com um só número de rastreio.`;
  }
  const key = `${input.store}#${n}:${paid.map((g) => g.letter).join("+")}|${waiting.map((g) => g.letter).join("+")}`;
  return { ok: true, order: { number: n, key, en: `${headEn} ${en}`, pt: `${headPt} ${pt}` } };
}

const RULE_EN =
  "a reminder on orders with more than one part (A, B, C...): please ship an order only when all of its parts are paid, and send all parts together under one tracking number. " +
  "If something prevents this for a specific order, please tell us in the group before shipping.";
const RULE_PT =
  "um lembrete sobre encomendas com mais de uma parte (A, B, C...): envie uma encomenda só quando todas as partes estiverem pagas, e todas juntas com um só número de rastreio. " +
  "Se algo o impedir numa encomenda, diga-nos no grupo antes de enviar.";

/** A mensagem inteira. withRule junta o lembrete geral antes das encomendas. */
export function shipTogetherMessage(orders: ShipTogetherOrder[], withRule: boolean): { text: string; textPt: string } {
  const list = (lines: string[]) => (lines.length === 1 ? lines[0] : lines.map((l, i) => `${i + 1}. ${l}`).join("\n"));
  const en = withRule ? RULE_EN : "please keep the parts together:";
  const pt = withRule ? RULE_PT : "pedimos que mantenha as partes juntas:";
  return {
    text: `Hi Mia, ${en}\n${list(orders.map((o) => o.en))}\nThank you!`,
    textPt: `Olá Mia, ${pt}\n${list(orders.map((o) => o.pt))}\nObrigado!`,
  };
}

/** Uma mensagem de texto livre já trata de juntar as partes desta encomenda? (para não repetir o pedido) */
export function asksShipTogether(text: string, number: string): boolean {
  return new RegExp(`(^|\\D)${number}(\\D|$)`).test(text) && /\b(together|one parcel|same (tracking|parcel)|separate(ly)? parcels?|hold)\b/i.test(text);
}
