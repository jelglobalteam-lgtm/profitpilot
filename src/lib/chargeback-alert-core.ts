/**
 * Aviso no grupo da equipa: cada alerta novo do Chargeback.io (pedido do Emanuel, 29/12/2026).
 * O Chargeback.io não liga sozinho um alerta a uma encomenda paga em várias cobranças (venda extra depois da compra):
 * aqui compara-se o valor com cada cobrança e com a soma delas. Só avisa, nunca reembolsa.
 * Documentação: https://api.chargeback.io/api/public/docs/ (secção Webhooks).
 */
import { createHmac, timingSafeEqual } from "node:crypto";

type Json = Record<string, unknown>;

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Horas que cada serviço dá para resolver um alerta, contadas da hora do alerta. Os outros não têm prazo publicado. */
const WINDOW_HOURS: Record<string, number> = { ethoca: 24, cdrn: 72 };
/** A data da compra no alerta pode vir sem hora, por isso aceita-se o dia antes e o dia depois. */
export const SEARCH_DAYS = 1;

/* ---------- Assinatura ---------- */

/** JSON com as chaves por ordem e sem espaços, como o Chargeback.io o assina. */
export function canonicalJson(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  if (v === null || typeof v !== "object") return JSON.stringify(v);
  const o = v as Json;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(",")}}`;
}

/** O exemplo deles em Python escreve os acentos como \uXXXX. */
const asciiOnly = (s: string) => s.replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);

/** Os exemplos deles em Python e em Node diferem nos acentos: aceita-se qualquer das formas, todas com a mesma chave. */
export function signatureOk(rawBody: string, payload: unknown, signature: string | null, secret: string): boolean {
  if (!secret || !signature || !/^[0-9a-f]{64}$/.test(signature)) return false;
  const given = Buffer.from(signature, "hex");
  const canonical = canonicalJson(payload);
  return [canonical, asciiOnly(canonical), rawBody].some((text) => timingSafeEqual(createHmac("sha256", secret).update(text, "utf8").digest(), given));
}

/* ---------- O alerta ---------- */

export type ChargebackAlert = {
  id: string;
  service: string;
  /** O valor do alerta e, se vier convertido, também o convertido. */
  amounts: { amount: number; currency: string }[];
  boughtAt: Date | null;
  alertedAt: Date | null;
  cardEnd: string;
  /** Referências do pagamento, quando o Chargeback.io já o encontrou. */
  paymentIds: string[];
};

const str = (v: unknown) => (typeof v === "string" || typeof v === "number" ? String(v).trim() : "");
const date = (v: unknown) => {
  const d = new Date(str(v));
  return str(v) && !Number.isNaN(d.getTime()) ? d : null;
};

export function parseAlert(p: Json): ChargebackAlert | null {
  const id = str(p.alert_id) || str(p.event_id);
  if (!id) return null;
  const amounts = [[p.amount, p.currency], [p.converted_amount, p.converted_currency]]
    .map(([a, c]) => ({ amount: Number(str(a) || NaN), currency: str(c).toUpperCase() }))
    .filter((m) => m.amount > 0 && /^[A-Z]{3}$/.test(m.currency));
  const ids = Array.isArray(p.transaction_id) ? p.transaction_id : [p.transaction_id];
  return {
    id,
    service: str(p.alert_service).toLowerCase(),
    amounts,
    boughtAt: date(p.transaction_timestamp),
    alertedAt: date(p.alert_timestamp) ?? date(p.created_at),
    cardEnd: str(p.card_last4),
    paymentIds: ids.map(str).filter(Boolean),
  };
}

/** Dias (UTC) em que se procura a compra. */
export function searchRange(boughtAt: Date): { from: Date; to: Date } {
  const day = Math.floor(boughtAt.getTime() / DAY) * DAY;
  return { from: new Date(day - SEARCH_DAYS * DAY), to: new Date(day + (SEARCH_DAYS + 1) * DAY - 1000) };
}

/* ---------- A encomenda ---------- */

export type AlertOrder = {
  id: string;
  name: string;
  currency: string;
  refunded: number;
  /** Estorno já existente no Shopify: num perdido o banco já levou o dinheiro, e isso não aparece como reembolso. */
  dispute: "" | "aberto" | "perdido";
  /** Só as cobranças feitas. */
  charges: { ids: string[]; amount: number; cardEnd: string }[];
};

/** "certa": o alerta traz a referência do pagamento. "provavel": valor, data e cartão. "possivel": só valor e data. */
export type AlertMatch = { sure: "certa" | "provavel" | "possivel"; orders: AlertOrder[] };

const same = (a: number, b: number) => Math.abs(a - b) < 0.005;
/** Um estorno ganho não conta. Um estado desconhecido conta como aberto, para se ir ver. */
export function disputeOf(statuses: string[]): AlertOrder["dispute"] {
  const live = statuses.map((s) => s.toUpperCase()).filter((s) => s !== "WON");
  if (live.some((s) => s === "LOST" || s === "ACCEPTED")) return "perdido";
  return live.length ? "aberto" : "";
}

export const paidOf = (o: AlertOrder) => o.charges.reduce((s, c) => s + c.amount, 0);
const tail = (id: string) => id.replace(/^gid:\/\/shopify\/\w+\//, "");

export function matchAlert(a: ChargebackAlert, orders: AlertOrder[]): AlertMatch | null {
  const refs = new Set(a.paymentIds.map(tail));
  const byRef = orders.filter((o) => [o.id, ...o.charges.flatMap((c) => c.ids)].some((id) => id && refs.has(tail(id))));
  if (byRef.length) return { sure: "certa", orders: byRef };

  const byAmount = orders.filter((o) =>
    a.amounts.some((m) => m.currency === o.currency && (o.charges.some((c) => same(c.amount, m.amount)) || (o.charges.length > 1 && same(paidOf(o), m.amount)))),
  );
  // Nos alertas vistos, dos quatro algarismos do cartão só os dois últimos eram os verdadeiros.
  const end = a.cardEnd.slice(-2);
  const byCard = /^\d{2}$/.test(end) ? byAmount.filter((o) => o.charges.some((c) => c.cardEnd.endsWith(end))) : [];
  // Uma encomenda do mesmo valor sem cartão no Shopify também pode ser a certa: não se esconde.
  const noCard = byAmount.filter((o) => !o.charges.some((c) => c.cardEnd));
  if (byCard.length) return noCard.length ? { sure: "possivel", orders: [...byCard, ...noCard] } : { sure: "provavel", orders: byCard };
  return byAmount.length ? { sure: "possivel", orders: byAmount } : null;
}

/* ---------- A mensagem ---------- */

const SYMBOL: Record<string, string> = { EUR: "€", USD: "USD", GBP: "£" };
const money = (n: number, currency: string) => `${n.toFixed(2).replace(".", ",")} ${SYMBOL[currency] ?? currency}`;
const part = (d: Date, timeZone: string, o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("pt-PT", { timeZone, ...o }).format(d);
const dayMonth = (d: Date, timeZone: string) => part(d, timeZone, { day: "2-digit", month: "2-digit" });
const lisbonTime = (d: Date) => `${dayMonth(d, "Europe/Lisbon")} às ${part(d, "Europe/Lisbon", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}`;
const list = (xs: string[], word: string) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} ${word} ${xs[xs.length - 1]}`);

const allBack = (o: AlertOrder) => o.charges.length > 0 && o.refunded >= paidOf(o) - 0.005;

/** O Shopify diz o estorno por encomenda, não por cobrança: com várias, não se sabe qual o banco levou. */
const lostAll = (o: AlertOrder) => o.dispute === "perdido" && o.charges.length === 1;

/** O que já aconteceu ao dinheiro desta encomenda, para não se devolver duas vezes. */
function moneyState(o: AlertOrder): string[] {
  const out: string[] = [];
  if (allBack(o)) out.push("já está toda devolvida no Shopify");
  else if (o.refunded > 0) out.push(`já tem ${money(o.refunded, o.currency)} devolvidos`);
  if (lostAll(o)) out.push("já teve um estorno perdido: o banco já levou o dinheiro, não reembolsar");
  else if (o.dispute === "perdido") out.push("já teve um estorno perdido, que pode ser de outra cobrança: ver qual foi antes de reembolsar");
  if (o.dispute === "aberto") out.push("já tem um estorno no Shopify: não reembolsar sem o ver primeiro");
  return out;
}

function orderLines(match: AlertMatch | null | "falhou"): string[] {
  if (match === "falhou") return ["Não consegui procurar a encomenda no Shopify. É preciso procurá-la à mão."];
  if (!match) return ["Não encontrei nenhuma encomenda com este valor nesses dias. É preciso procurá-la à mão."];
  const states = match.orders.flatMap((o) => moneyState(o).map((s) => `A ${o.name} ${s}.`));
  if (match.orders.length > 1) return [`Pode ser a ${list(match.orders.map((o) => o.name), "ou a")}: confirmar qual é antes de reembolsar.`, ...states];
  const o = match.orders[0]!;
  const lines = [
    match.sure === "certa"
      ? `É a encomenda ${o.name}.`
      : match.sure === "provavel"
        ? `Deve ser a encomenda ${o.name}: o valor, a data e os dois últimos algarismos do cartão batem certo.`
        : `Pode ser a encomenda ${o.name}: o valor e a data batem certo, mas o cartão não a confirma. Confirmar antes de reembolsar.`,
  ];
  if (o.charges.length > 1) lines.push(`Foi paga em ${o.charges.length} cobranças: ${list(o.charges.map((c) => money(c.amount, o.currency)), "e")}.`);
  return [...lines, ...states];
}

/** Texto para o grupo. Leva o número do alerta: dois alertas do mesmo valor são duas mensagens diferentes. */
export function alertText(a: ChargebackAlert, match: AlertMatch | null | "falhou", now: Date): string {
  const m = a.amounts[0];
  const head = `Alerta de estorno na RivaSylt (Chargeback.io): ${m ? money(m.amount, m.currency) : "sem valor indicado"}${a.boughtAt ? `, compra de ${dayMonth(a.boughtAt, "UTC")}` : ""}.`;
  const lines = [head, ...orderLines(match)];

  // Sem prazo só quando a encomenda é quase certa e já não há o que devolver.
  const settled = match && match !== "falhou" && match.sure !== "possivel" && match.orders.every((o) => allBack(o) || lostAll(o));
  if (!settled) {
    const hours = WINDOW_HOURS[a.service];
    const until = hours && a.alertedAt ? new Date(a.alertedAt.getTime() + hours * HOUR) : null;
    if (!until) lines.push("O alerta não traz prazo: antes de reembolsar, ver no painel se ainda é preciso.");
    else if (until <= now) lines.push(`O prazo para travar o estorno acabou a ${lisbonTime(until)}: um reembolso agora já pode não o travar.`);
    else lines.push(`Prazo para o reembolso travar o estorno: ${lisbonTime(until)}. Antes de reembolsar, ver no Shopify se o Chargeback.io já devolveu.`);
  }
  lines.push(`Alerta ${a.id}: https://app.chargeback.io`);
  return lines.join("\n");
}
