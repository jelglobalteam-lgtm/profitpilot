import type { Part } from "@/lib/primeflow/core";
import { asksShipTogether } from "@/lib/mia-ship-together";

/**
 * Lista diária para a Mia: as encomendas com várias partes, todas pagas, que ela deve enviar nesse dia, cada uma junta.
 * Sai sem o sim do Emanuel (decisão dele, 23/12/2026 18:39), mas só com este formato. Quem pede indica a loja e os
 * números; o texto e o dia são escritos aqui, depois de os dados da PrimeFlow confirmarem cada encomenda.
 */

/** Encomendas por lista. */
export const DAILY_LIST_MAX_ORDERS = 40;
/** Uma mensagem à mão no grupo conta como o mesmo pedido durante este tempo. */
export const GROUP_REPEAT_MS = 3 * 86_400_000;

/** Estados em que a parte está paga, por enviar e sem nada que a prenda. */
const READY = new Set(["processing", "waiting for tracking update"]);
const CANCELLED = /^cancell?ed$/i;

export type DailyOrder = { number: string; key: string };

/** A encomenda pode ir na lista? Cada linha da PrimeFlow é uma parte (A-1 e A-2 também saem em separado). Na dúvida, fica de fora. */
export function planDailyOrder(input: { store: string; number: string; complete: boolean }, all: Part[]): { ok: true; order: DailyOrder } | { ok: false; why: string } {
  const no = (why: string) => ({ ok: false as const, why });
  if (!input.complete) return no("a PrimeFlow não devolveu todas as partes");
  const parts = all.filter((p) => !CANCELLED.test(p.status));
  const lines = new Set<string>();
  for (const p of parts) {
    const m = /^(\d+)-([A-Z]+(?:-\d+)?)$/.exec(p.number);
    if (!m || m[1] !== input.number) return no(`parte com número inesperado (${p.number})`);
    if (p.shippedOn) return no(`a parte ${p.number} já saiu`);
    if (p.refunded) return no(`a parte ${p.number} tem um estorno`);
    if (!p.paid) return no(`a parte ${p.number} está por pagar`);
    if (!READY.has(p.status.toLowerCase())) return no(`a parte ${p.number} não está pronta para enviar (estado ${p.status || "desconhecido"})`);
    lines.add(m[2]);
  }
  if (lines.size < 2) return no("não tem duas partes por enviar");
  const labels = new Set(parts.map((p) => p.tracking));
  if (labels.size === 1 && !labels.has("")) return no("as partes já têm o mesmo rastreio");
  return { ok: true, order: { number: input.number, key: `${input.store}#${input.number}:${letters(lines)}|` } };
}

/** Mesma forma da chave de planShipTogether com tudo pago, para um pedido não repetir o outro. */
const letters = (lines: Set<string>) => [...new Set([...lines].map((l) => l.split("-")[0]))].sort((a, b) => a.localeCompare(b)).join("+");

/** Loja e número guardados na chave de um pedido verificado. */
export function orderOfKey(key: string): { store: string; number: string; allPaid: boolean } | null {
  const m = /^([a-z-]+)#(\d+):[A-Z+]*\|([A-Z+]*)$/.exec(key);
  return m ? { store: m[1], number: m[2], allPaid: !m[3] } : null;
}

/** Hora da China até à qual ela trata a lista desse dia (Mia, 23/12/2026: 11:30). */
const CUTOFF_MIN = 11 * 60 + 30;

/** Dia de envio (AAAA-MM-DD) de uma lista que segue agora: hoje na China até à hora limite, depois o dia seguinte. */
export function listDay(now: Date): string {
  // A China está sempre em UTC+8, sem hora de verão.
  const china = new Date(now.getTime() + 8 * 3_600_000);
  if (china.getUTCHours() * 60 + china.getUTCMinutes() >= CUTOFF_MIN) china.setUTCDate(china.getUTCDate() + 1);
  return china.toISOString().slice(0, 10);
}

export const listRef = (day: string, store: string) => `${day} ${store}`;
export const refDay = (ref: string) => ref.slice(0, 10);

/** O texto que o Emanuel viu e autorizou. Qualquer outro formato precisa do sim dele. */
export function dailyListMessage(day: string, storeLabel: string, numbers: string[]): { text: string; textPt: string } {
  const [, m, d] = day.split("-");
  const list = numbers.map((n) => `#${n}`).join(", ");
  return {
    text: `Orders for ${d}/${m} (${storeLabel}). All parts are paid, please ship each order together:\n${list}`,
    textPt: `Encomendas para ${d}/${m} (${storeLabel}). Todas as partes estão pagas, envie cada encomenda junta:\n${list}`,
  };
}

/** Pontos de uma mensagem numerada: o que se diz de uma encomenda não conta para as outras. */
const points = (text: string) => text.split(/\n(?=\s*\d+[.)]\s)/);
const mentions = (text: string, number: string) => new RegExp(`(^|\\D)${number}(\\D|$)`).test(text);

/**
 * Esta mensagem já pede para enviar esta encomenda junta? Com tudo pago (allPaid), um pedido antigo para segurar uma parte
 * até outra ser paga não é o mesmo: a Mia ainda não sabe que já pode enviar.
 */
export function alreadyAsked(text: string, number: string, allPaid: boolean): boolean {
  return points(text).some((p) => asksShipTogether(p, number) && !(allPaid && /\b(hold|until|once|waiting)\b/i.test(p)));
}

/** Pedimos à Mia para não enviar ou cancelar esta encomenda? Então não pode ir numa lista a pedir o envio. */
export function askedNotToShip(text: string, number: string): boolean {
  return points(text).some((p) => mentions(p, number) && /(\b(do not|don['’]?t|not to|stop)\b[^.\n]{0,30}\b(re)?(ship|send|process)|\bcancel)/i.test(p) && !asksShipTogether(p, number));
}

export type Said = { at: Date; text: string };

export type SendCheck =
  | { do: "enviar" }
  | { do: "cancelar"; why: string }
  | { do: "pedir_sim"; why: string }
  /** Lista diária sem as que já estão no grupo. */
  | { do: "encurtar"; keys: string[]; text: string; textPt: string };

const names = (ns: string[]) => ns.map((n) => `#${n}`).join(", ");

/**
 * Última conferência de um pedido escrito pelo servidor, com o grupo acabado de ler. A 23/12/2026 a lista foi enviada à mão
 * às 18:38 e a app repetiu-a às 18:40, porque a última leitura era das 18:25.
 */
export function checkBeforeSend(
  row: { kind: string; orderKeys: string[]; ref: string; approvedHow: string },
  group: Said[],
  now: Date,
  storeLabel: (store: string) => string,
): SendCheck {
  const orders = row.orderKeys.map((key) => ({ key, ...orderOfKey(key) }));
  const known = orders.filter((o): o is { key: string; store: string; number: string; allPaid: boolean } => Boolean(o.number));
  if (!known.length || known.length !== orders.length) return { do: "pedir_sim", why: "não se conseguiu conferir com o grupo: confirme" };
  const said = group.filter((g) => now.getTime() - g.at.getTime() < GROUP_REPEAT_MS);
  const stopped = known.filter((o) => said.some((g) => askedNotToShip(g.text, o.number)));
  const asked = known.filter((o) => !stopped.includes(o) && said.some((g) => alreadyAsked(g.text, o.number, o.allPaid)));
  const left = known.filter((o) => !stopped.includes(o) && !asked.includes(o));
  if (!left.length && !stopped.length) return { do: "cancelar", why: `Já estava pedido no grupo (${names(asked.map((o) => o.number))}): não saiu.` };
  // Com o sim dele, só não se repete o que já lá está inteiro.
  if (row.approvedHow !== "politica") return { do: "enviar" };
  if (stopped.length && (row.kind !== "lista_diaria" || !left.length))
    return { do: "pedir_sim", why: `no grupo pediu-se para não enviar ${names(stopped.map((o) => o.number))}: confirme` };
  if (row.kind === "lista_diaria") {
    if (refDay(row.ref) !== listDay(now)) return { do: "pedir_sim", why: "passou a hora limite da lista: confirme se ainda faz sentido" };
    if (left.length === known.length) return { do: "enviar" };
    return { do: "encurtar", keys: left.map((o) => o.key), ...dailyListMessage(refDay(row.ref), storeLabel(left[0].store), left.map((o) => o.number)) };
  }
  return asked.length ? { do: "pedir_sim", why: `${names(asked.map((o) => o.number))} já está no grupo: confirme se quer repetir` } : { do: "enviar" };
}
