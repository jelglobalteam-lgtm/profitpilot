/**
 * Leitura da PrimeFlow pela API de clientes (https://primeflowapp.com/client-api), para as rotinas não
 * precisarem do navegador. Só leitura: nada aqui altera encomendas, cotações ou saldo.
 */

type Json = Record<string, unknown>;
export type PfResult = { status: number; body: Json | null };
/** Um pedido à API. O adaptador trata da chave e da rede. */
export type PfCall = (path: string, body: Json) => Promise<PfResult>;

export class PrimeFlowError extends Error {}

const PAGE_LIMIT = 6;
const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const num = (v: unknown) => {
  const n = Number(str(v).replace(",", "."));
  return Number.isFinite(n) ? n : 0;
};
const obj = (v: unknown): Json => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : {});
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);
const eur = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;

export const ORDER_STATUS: Record<string, number> = {
  nao_cotado: 0,
  processando: 1,
  processado: 2,
  em_transito: 3,
  em_espera: 4,
  cancelado: 5,
  atrasado: 6,
  erro_morada: 7,
  aguarda_rastreio: 8,
  reembolso: 17,
  reenvio: 18,
};
export const PRODUCT_STATUS = [
  "open-quotations",
  "accepted",
  "bidding",
  "new-price",
  "new-variant",
  "add-country",
  "quotation-not-done",
  "new-message",
  "out-of-stock",
] as const;

/** Pedido com uma repetição quando a PrimeFlow está ocupada (429 ou 503: nada foi processado). */
export async function request(call: PfCall, path: string, body: Json, wait: (ms: number) => Promise<void>): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    const r = await call(path, body);
    if ((r.status === 429 || r.status === 503) && attempt === 0) {
      const asked = num(r.body?.retry_after_seconds);
      await wait(Math.min(asked > 0 ? asked : 10, 15) * 1000);
      continue;
    }
    if (r.status === 404) return {};
    if (r.status === 401) throw new PrimeFlowError("A PrimeFlow recusou a chave: o Emanuel tem de a rever em PrimeFlow, Definições, API key, e no cofre de acessos da app.");
    if (r.status === 403) throw new PrimeFlowError("A chave da PrimeFlow não tem permissão para isto.");
    if (r.status !== 200 || !r.body || r.body.success === false) {
      throw new PrimeFlowError(`A PrimeFlow respondeu ${r.status}${r.body?.message ? `: ${str(r.body.message).slice(0, 200)}` : ""}. Tentar na execução seguinte.`);
    }
    return obj(r.body.data);
  }
}

export type Part = {
  number: string;
  store: string;
  shopifyNumber: string;
  status: string;
  paid: boolean;
  quote: number;
  refunded: number;
  item: string;
  quantity: number;
  tracking: string;
  localTracking: string;
  lastUpdate: string;
  created: string;
  paidOn: string;
  shippedOn: string;
  supplier: string;
  note: string;
  address: string;
};

/** Cada linha da API é uma parte da encomenda (#1433-A, #1433-B, ...). */
export function toPart(o: Json): Part {
  const item = obj(o.line_item);
  const ful = Array.isArray(o.fulfillments) ? obj(o.fulfillments[0]) : obj(o.fulfillments);
  const a = obj(o.shipping_address);
  const store = obj(o.store);
  const name = str(a.name) || [a.first_name, a.last_name].map(str).filter(Boolean).join(" ");
  return {
    number: str(item.app_order_detail_number) || str(o.order_number),
    store: str(store.name) || str(store.shopify_store_name),
    shopifyNumber: str(o.shopify_order_number),
    status: str(o.status),
    paid: str(o.order_payment_status) === "1" || o.order_payment_status === true,
    quote: num(item.quote_price) || num(o.total_quote_price),
    refunded: num(item.refunded_amount),
    item: [item.product_title || item.product_name, item.product_variant_title].map(str).filter(Boolean).join(" / "),
    quantity: num(item.quantity),
    tracking: str(obj(o.tracking).airway_bill_number) || str(ful.tracking_number),
    localTracking: str(o.local_tracking_number),
    lastUpdate: [str(o.last_shipping_update), str(o.last_logistics_update_date)].filter(Boolean).join(" · "),
    created: str(o.created_date) || str(o.created_at),
    paidOn: str(o.payment_date) || str(o.paid_at),
    shippedOn: str(o.in_transit_date),
    supplier: str(obj(o.admin_supplier).name),
    note: str(item.supplier_note),
    address: [name, a.address1, a.address2, a.zip, a.city, a.province_code || a.province, a.country_code || a.country].map(str).filter(Boolean).join(", "),
  };
}

export async function fetchParts(call: PfCall, filter: Json, wait: (ms: number) => Promise<void>): Promise<{ parts: Part[]; total: number; complete: boolean }> {
  const parts: Part[] = [];
  let total = 0;
  for (let page = 1; page <= PAGE_LIMIT; page++) {
    const d = await request(call, "get-orders-for-client", { ...filter, page }, wait);
    const rows = list(d.orders_data);
    parts.push(...rows.map(toPart));
    total = num(d.total) || parts.length;
    const pages = num(d.pageCount) || 1;
    if (!rows.length || page >= pages) return { parts, total, complete: true };
  }
  return { parts, total, complete: false };
}

export function partLine(p: Part, full: boolean): string {
  const bits = [
    `${p.number}${p.store ? ` (${p.store})` : ""}`,
    p.status,
    p.paid ? "paga por nós" : "POR PAGAR por nós",
    p.quote ? eur(p.quote) : "sem preço",
    `${p.quantity}x ${p.item}`,
    p.tracking ? `rastreio ${p.tracking}` : "sem rastreio",
  ];
  if (p.localTracking) bits.push(`última milha ${p.localTracking}`);
  if (p.lastUpdate) bits.push(`último evento ${p.lastUpdate.slice(0, 160)}`);
  if (p.refunded) bits.push(`estornado ${eur(p.refunded)}`);
  if (p.note) bits.push(`nota do fornecedor: ${p.note.slice(0, 200)}`);
  if (full) {
    if (p.address) bits.push(`morada: ${p.address}`);
    bits.push(`criada ${p.created || "?"}${p.paidOn ? `, paga ${p.paidOn}` : ""}${p.shippedOn ? `, em trânsito ${p.shippedOn}` : ""}`);
    if (p.supplier) bits.push(`fornecedor ${p.supplier}`);
  }
  return bits.join(" · ");
}

export function ordersReport(parts: Part[], total: number, complete: boolean, limit: number): string {
  if (!parts.length) return "Nenhuma encomenda com esse filtro.";
  const by = new Map<string, number>();
  for (const p of parts) by.set(p.status || "?", (by.get(p.status || "?") ?? 0) + 1);
  const unpaid = parts.filter((p) => !p.paid && p.quote > 0 && !/cancel|refund/i.test(p.status));
  const head = [
    `${parts.length} parte(s)${complete ? "" : ` lidas de ${total}: lista incompleta, apertar o filtro`}: ${[...by].map(([k, n]) => `${k} ${n}`).join(", ")}.`,
    unpaid.length ? `Por pagar por nós, com preço: ${unpaid.length}, ${eur(unpaid.reduce((s, p) => s + p.quote, 0))}.` : "",
  ];
  const shown = parts.slice(0, limit).map((p) => partLine(p, false));
  if (parts.length > limit) shown.push(`(faltam ${parts.length - limit}: pedir com limit maior ou apertar o filtro)`);
  return [...head.filter(Boolean), ...shown].join("\n");
}

export function balanceReport(d: Json): string {
  return `Saldo da PrimeFlow: ${eur(num(d.balance))}${num(d.negative_balance) ? ` · negativo ${eur(num(d.negative_balance))}` : ""} · total ${eur(num(d.total_balance))}.`;
}

export function productsReport(d: Json): string {
  const rows = list(d.products_data);
  if (!rows.length) return "Nenhum produto nesse estado.";
  const lines = rows.slice(0, 100).map((p) =>
    [
      `[produto ${str(p.product_id)}] ${str(p.product_name)}`,
      str(p.store_name),
      str(p.status),
      `menor oferta ${str(p.lowest_bid) || "nenhuma"}`,
      `${num(p.total_sold)} vendidas`,
      `${num(p.unfulfilled_orders)} encomendas por processar`,
      str(p.quotation_requested_on) ? `pedida ${str(p.quotation_requested_on)}` : "",
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return `${num(d.total) || rows.length} produto(s)${rows.length > 100 ? " (primeiros 100)" : ""}:\n${lines.join("\n")}`;
}

/** Disputas e solicitações especiais têm a mesma forma: encomenda com uma lista de pedidos e a conversa. */
export function threadsReport(d: Json, key: "disputes" | "special_requests"): string {
  const rows = list(d[key]);
  if (!rows.length) return key === "disputes" ? "Nenhuma disputa nesse estado." : "Nenhuma solicitação especial nesse estado.";
  const out: string[] = [];
  for (const o of rows) {
    const inner = list(o[key]);
    for (const x of inner.length ? inner : [o]) {
      const talk = list(x.dispute_conversation ?? x.conversation);
      const last = talk[talk.length - 1];
      out.push(
        [
          `${str(o.app_order_detail_number) || str(o.order_number) || `encomenda ${str(o.order_id)}`} (${str(o.store_name)})`,
          str(o.product_title),
          str(x.dispute_issue) || str(x.category),
          str(x.requested_dispute_solution) ? `pedido: ${str(x.requested_dispute_solution)}` : "",
          str(x.dispute_status) || str(x.status),
          str(x.resolution_status) ? `resolução: ${str(x.resolution_status)}` : "",
          num(x.dispute_amount) ? `${num(x.dispute_amount)} ${str(x.amount_type) || str(x.currency)}` : "",
          last ? `última mensagem${last.sender_role ? ` (${str(last.sender_role)})` : ""}: ${(str(last.message) || str(last.description)).replace(/\s+/g, " ").slice(0, 300)}` : "",
        ]
          .filter(Boolean)
          .join(" · "),
      );
    }
  }
  return `${num(d.total) || out.length} registo(s):\n${out.join("\n")}`;
}

export function conversationReport(d: Json): string {
  const suppliers = list(d.suppliers);
  if (!suppliers.length) return "Sem conversa neste produto.";
  return suppliers
    .map((s) => {
      const msgs = list(s.conversation).map((m) => `${str(m.created_at)} ${str(m.created_by)}: ${str(m.description).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 1200)}`);
      return `${str(d.product_name)} · ${str(s.supplier_name)} (${num(s.message_count)} mensagens)\n${msgs.join("\n")}`;
    })
    .join("\n\n");
}
