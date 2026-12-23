/**
 * PrimeFlow pela API de clientes (https://primeflowapp.com/client-api), para as rotinas não precisarem do
 * navegador. As escritas (morada de envio, «morada confirmada», pedidos especiais, pedir e aceitar cotações)
 * só se gravam com confirm=true. Pagamentos, carregamentos, cancelamentos e disputas ficam fora daqui.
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

/** Caminhos que só leem: os únicos em que a chave de edição pode substituir a de leitura. */
export const isReadPath = (path: string) => /^get-[a-z-]+$/.test(path);

/**
 * Contingência da chave de leitura: se a PrimeFlow a recusar (401) ou ela faltar no cofre (primary = null), as
 * leituras repetem-se com a chave de edição. As escritas nunca passam por aqui. O 401 da PrimeFlow também serve
 * para parâmetros em falta; nesse caso a segunda chave dá a mesma resposta e não conta como contingência.
 */
export function withReadFallback(primary: PfCall | null, backup: () => Promise<PfCall | null>, onFallback: () => void): PfCall {
  let spare: PfCall | null | undefined;
  let useSpare = !primary;
  return async (path, body) => {
    if (!isReadPath(path)) throw new PrimeFlowError(`Pedido recusado: «${path}» não é uma leitura.`);
    const first = !useSpare && primary ? await primary(path, body) : null;
    if (first && first.status !== 401) return first;
    if (spare === undefined) spare = await backup();
    if (!spare) return first ?? { status: 401, body: { message: "falta a chave de leitura no cofre" } };
    const second = await spare(path, body);
    if (second.status === 200) {
      useSpare = true;
      onFallback();
    }
    return second;
  };
}

/** Pedido com uma repetição quando a PrimeFlow está ocupada (429 ou 503: nada foi processado). */
export async function request(call: PfCall, path: string, body: Json, wait: (ms: number) => Promise<void>): Promise<Json> {
  return obj((await send(call, path, body, wait, false)).data);
}

/** Como request, mas devolve a resposta inteira e trata 404 como erro (numa escrita, 404 não é «lista vazia»). */
export async function send(call: PfCall, path: string, body: Json, wait: (ms: number) => Promise<void>, write = true): Promise<Json> {
  for (let attempt = 0; ; attempt++) {
    const r = await call(path, body);
    if ((r.status === 429 || r.status === 503) && attempt === 0) {
      const asked = num(r.body?.retry_after_seconds);
      await wait(Math.min(asked > 0 ? asked : 10, 15) * 1000);
      continue;
    }
    if (r.status === 404 && !write) return {};
    // 409 nos pedidos por produto (cotações) = nenhum produto passou; a resposta traz o motivo de cada um.
    if (r.status === 409 && write && Array.isArray(r.body?.data)) return r.body;
    if (r.status === 403 && write) {
      throw new PrimeFlowError("A chave da PrimeFlow só tem leitura: o Emanuel tem de criar uma chave de edição em PrimeFlow, Definições, API key, e trocá-la no cofre de acessos da app («PrimeFlow API»).");
    }
    if (r.status === 401) throw new PrimeFlowError(`A PrimeFlow recusou a chave: o Emanuel tem de a rever em PrimeFlow, Definições, API key, e no cofre de acessos da app.${r.body?.message ? ` Resposta: «${str(r.body.message).slice(0, 200)}».` : ""}`);
    if (r.status === 403) throw new PrimeFlowError("A chave da PrimeFlow não tem permissão para isto.");
    if (r.status !== 200 || !r.body || r.body.success === false) {
      throw new PrimeFlowError(`A PrimeFlow respondeu ${r.status}${r.body?.message ? `: ${str(r.body.message).slice(0, 200)}` : ""}. Tentar na execução seguinte.`);
    }
    return r.body;
  }
}

/** Morada de envio como a PrimeFlow a guarda e como a update-address a recebe. */
export type PfAddress = {
  first_name: string;
  last_name: string;
  email: string;
  phone: string;
  company: string;
  address1: string;
  address2: string;
  city: string;
  zip: string;
  province: string;
  province_code: string;
  country_name: string;
};
export const ADDRESS_FIELDS = ["first_name", "last_name", "email", "phone", "company", "address1", "address2", "city", "zip", "province", "province_code", "country_name"] as const;
const ADDRESS_REQUIRED = ["first_name", "email", "address1", "city", "zip", "country_name"] as const;

export type Part = {
  /** Id da linha na PrimeFlow (= mapping id dos pedidos especiais e do cancel-order). */
  id: number;
  /**
   * Id da encomenda na PrimeFlow (order_group_id), o order_id do update-address e do
   * update-bypass-address-error-order. Não é o id da linha: com o id da linha a PrimeFlow responde
   * «Order not found» (20/12/2026, #1663). Várias partes podem ter o mesmo.
   */
  orderId: number;
  /** Ids de ligação (mapping_ids) desta parte, para pedidos especiais. */
  mappingIds: number[];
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
  shipping: PfAddress;
};

/** Cada linha da API é uma parte da encomenda (#1433-A, #1433-B, ...). */
export function toPart(o: Json): Part {
  const item = obj(o.line_item);
  const ful = Array.isArray(o.fulfillments) ? obj(o.fulfillments[0]) : obj(o.fulfillments);
  const a = obj(o.shipping_address);
  const store = obj(o.store);
  const name = str(a.name) || [a.first_name, a.last_name].map(str).filter(Boolean).join(" ");
  return {
    id: Math.floor(num(o.id)),
    orderId: Math.floor(num(o.order_group_id)),
    mappingIds: (Array.isArray(o.mapped_order_ids) && o.mapped_order_ids.length ? o.mapped_order_ids : [o.id]).map((v) => Math.floor(num(v))).filter((n) => n > 0),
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
    shipping: {
      first_name: str(a.first_name) || (str(a.last_name) ? "" : str(a.name)),
      last_name: str(a.last_name),
      email: str(a.email) || str(o.email),
      phone: str(a.phone),
      company: str(a.company),
      address1: str(a.address1),
      address2: str(a.address2),
      city: str(a.city),
      zip: str(a.zip),
      province: str(a.province),
      province_code: str(a.province_code),
      country_name: str(a.country),
    },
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

/**
 * Carregamentos do saldo (get-topups), todos os estados. Cada linha: data de envio, valor creditado, estado,
 * meio de pagamento, referência e nota. No fim, o total aprovado e quantos ficaram por aprovar ou falharam.
 */
export function topupsReport(pages: Json[]): string {
  const rows = pages.flatMap((d) => list(d.topups));
  const balance = pages.length ? num(obj(pages[0].balance_summary).balance) : 0;
  if (!rows.length) return `Nenhum carregamento nesse período. Saldo disponível: ${eur(balance)}.`;
  const by = new Map<string, { n: number; total: number }>();
  for (const t of rows) {
    const k = str(t.status) || "sem estado";
    const v = by.get(k) ?? { n: 0, total: 0 };
    by.set(k, { n: v.n + 1, total: v.total + num(t.amount) });
  }
  const head = `${rows.length} carregamento(s): ${[...by].map(([k, v]) => `${k} ${v.n} (${eur(v.total)})`).join(", ")}. Saldo disponível: ${eur(balance)}.`;
  const lines = rows.map((t) =>
    [
      str(t.submitted_at),
      `${eur(num(t.amount))}${str(t.currency) && str(t.currency) !== "EUR" ? ` ${str(t.currency)}` : ""}`,
      str(t.status),
      str(t.status_changed_at) && str(t.status_changed_at) !== str(t.submitted_at) ? `mudou ${str(t.status_changed_at)}` : "",
      str(t.payment_method),
      str(t.reference) ? `ref. ${str(t.reference)}` : "",
      str(t.description) ? `nota: ${str(t.description)}` : "",
      `[id ${str(t.id)}]`,
    ]
      .filter(Boolean)
      .join(" · "),
  );
  return [head, ...lines].join("\n");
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

/**
 * Partes que ainda se podem mudar de morada: sem rastreio e fora de trânsito, entrega, cancelamento ou
 * reembolso. Numa parte já enviada a morada nova só ficaria no papel e a transportadora não a via.
 */
export function addressBlock(p: Part): string {
  if (p.tracking || p.localTracking) return "já tem rastreio";
  if (/transit|deliver|cancel|refund|reship|return/i.test(p.status)) return `estado ${p.status}`;
  return "";
}

const showAddress = (a: PfAddress) =>
  [[a.first_name, a.last_name].filter(Boolean).join(" "), a.company, a.address1, a.address2, a.zip, a.city, a.province_code || a.province, a.country_name, a.phone, a.email]
    .filter(Boolean)
    .join(", ");

/** Telefone só com dígitos: a PrimeFlow recusa espaços, traços e o «+». */
export const phoneDigits = (v: string) => v.replace(/\D/g, "");

export type AddressPlan = {
  /** Um pedido por encomenda da PrimeFlow (orderId), com todas as partes que ele muda. */
  writes: Array<{ part: Part; parts: Part[]; body: Json; after: PfAddress }>;
  /** Partes que ficam como estão, com o motivo. */
  skipped: Array<{ part: Part; reason: string }>;
  error: string;
};

/**
 * Junta a morada nova (só os campos dados) à atual de cada parte e decide o que gravar.
 * Campos vazios na morada nova não apagam nada: para limpar um campo opcional, enviar "-".
 */
export function planAddress(parts: Part[], change: Partial<PfAddress>, only = ""): AddressPlan {
  const plan: AddressPlan = { writes: [], skipped: [], error: "" };
  const wanted = only.trim().replace(/^#/, "").toUpperCase();
  const chosen = wanted ? parts.filter((p) => p.number.replace(/^#/, "").toUpperCase() === wanted) : parts;
  if (!parts.length) return { ...plan, error: "A encomenda não está na PrimeFlow." };
  if (!chosen.length) return { ...plan, error: `Não há a parte ${only} nesta encomenda (há ${parts.map((p) => p.number).join(", ")}).` };
  const given = ADDRESS_FIELDS.filter((k) => str(change[k]));
  if (!given.length) return { ...plan, error: "Indique pelo menos um campo da morada nova." };
  for (const part of chosen) {
    const why = addressBlock(part);
    if (why) {
      plan.skipped.push({ part, reason: why });
      continue;
    }
    const after = { ...part.shipping };
    for (const k of given) after[k] = str(change[k]) === "-" ? "" : str(change[k]);
    after.phone = phoneDigits(after.phone);
    const missing = ADDRESS_REQUIRED.filter((k) => !after[k]);
    if (missing.length) {
      plan.skipped.push({ part, reason: `faltam campos obrigatórios: ${missing.join(", ")}` });
      continue;
    }
    if (ADDRESS_FIELDS.every((k) => after[k] === (k === "phone" ? phoneDigits(part.shipping.phone) : part.shipping[k]))) {
      plan.skipped.push({ part, reason: "a morada já é esta" });
      continue;
    }
    if (!part.orderId) {
      plan.skipped.push({ part, reason: "a PrimeFlow não deu o id da encomenda (order_group_id) desta parte" });
      continue;
    }
    // A morada é da encomenda: partes com o mesmo orderId vão num só pedido.
    const same = plan.writes.find((w) => w.part.orderId === part.orderId);
    if (same) {
      same.parts.push(part);
      continue;
    }
    const body: Json = { order_id: part.orderId };
    for (const k of ADDRESS_FIELDS) if (after[k] || !ADDRESS_REQUIRED.includes(k as never)) body[k] = after[k];
    plan.writes.push({ part, parts: [part], body, after });
  }
  return plan;
}

export function addressPlanReport(plan: AddressPlan, done: boolean): string {
  if (plan.error) return plan.error;
  const lines: string[] = [];
  for (const w of plan.writes) {
    lines.push(`${w.parts.map((p) => `${p.number} (${p.status})`).join(", ")}: ${done ? "GRAVADA" : "a gravar"}`);
    lines.push(`  antes: ${showAddress(w.part.shipping) || "(vazia)"}`);
    lines.push(`  depois: ${showAddress(w.after)}`);
  }
  for (const s of plan.skipped) lines.push(`${s.part.number} (${s.part.status}): fica como está, ${s.reason}.`);
  if (!plan.writes.length) lines.unshift("Nada a gravar.");
  else if (!done) lines.unshift("PRÉ-VISUALIZAÇÃO (nada gravado na PrimeFlow). Repita com confirm=true para gravar.");
  return lines.join("\n");
}

/** Confere, depois de gravar, se a PrimeFlow ficou com a morada pedida. Devolve as diferenças por parte. */
export function addressMismatches(plan: AddressPlan, fresh: Part[]): string[] {
  const out: string[] = [];
  for (const w of plan.writes) {
    for (const part of w.parts) {
      const now = fresh.find((p) => p.id === part.id);
      if (!now) {
        out.push(`${part.number}: não voltou a aparecer na leitura`);
        continue;
      }
      const diff = (["first_name", "last_name", "address1", "address2", "city", "zip", "country_name"] as const).filter(
        (k) => now.shipping[k].toLowerCase() !== w.after[k].toLowerCase(),
      );
      if (diff.length) out.push(`${part.number}: a PrimeFlow mostra outro valor em ${diff.join(", ")}`);
    }
  }
  return out;
}

/** Partes em erro de morada (as únicas que o «morada confirmada» mexe). */
export function addressErrorParts(parts: Part[]): Part[] {
  return parts.filter((p) => /address/i.test(p.status) && p.orderId);
}

/** order_id do update-bypass-address-error-order: um por encomenda da PrimeFlow, sem repetidos. */
export const bypassOrderIds = (parts: Part[]) => [...new Set(parts.map((p) => p.orderId))];

/** Resposta do update-bypass-address-error-order: ids tratados e os que falharam, com o motivo. */
export function bypassReport(body: Json, parts: Part[]): string {
  const d = { ...body, ...obj(body.data) };
  const name = (id: unknown) => {
    const hit = parts.filter((p) => p.orderId === Math.floor(num(id))).map((p) => p.number);
    return hit.length ? hit.join(" e ") : `id ${str(id)}`;
  };
  const ok = Array.isArray(d.ids) ? (d.ids as unknown[]) : [];
  const lines = ok.length ? [`Morada confirmada na PrimeFlow: ${ok.map(name).join(", ")}.`] : ["A PrimeFlow não confirmou nenhuma parte."];
  // A documentação mostra a lista de erros ora como lista, ora como objeto por motivo: aceitar as duas.
  const errors: Json[] = Array.isArray(d.error) ? list(d.error) : Object.entries(obj(d.error)).map(([k, v]) => ({ message: k, ...obj(v) }));
  for (const e of errors) {
    const ids = Array.isArray(e.ids) ? (e.ids as unknown[]) : [];
    if (ids.length) lines.push(`${str(e.message) || str(e.type) || "erro"}: ${ids.map(name).join(", ")}.`);
  }
  return lines.join("\n");
}

/** Categorias do create-special-request (pedido especial sobre uma encomenda). */
export const SPECIAL_CATEGORY: Record<string, number> = {
  prova_envio: 1,
  prova_entrega: 2,
  prova_envio_e_entrega: 3,
  outro: 4,
  rastreio_local: 5,
  mudar_tamanho_variante: 6,
};

/** Corpo do create-special-request para uma encomenda (ou só uma parte). Todas as ligações são da mesma encomenda. */
export function planSpecialRequest(parts: Part[], category: string, description: string, only = ""): { body: Json | null; chosen: Part[]; error: string } {
  const fail = (error: string) => ({ body: null, chosen: [] as Part[], error });
  if (!parts.length) return fail("A encomenda não está na PrimeFlow.");
  if (!(category in SPECIAL_CATEGORY)) return fail(`Categoria inválida: ${category}. Usar ${Object.keys(SPECIAL_CATEGORY).join(", ")}.`);
  const text = description.trim();
  if (text.length < 10) return fail("Escreva a descrição do pedido ao fornecedor (pelo menos 10 caracteres).");
  const wanted = only.trim().replace(/^#/, "").toUpperCase();
  const chosen = wanted ? parts.filter((p) => p.number.replace(/^#/, "").toUpperCase() === wanted) : parts;
  if (!chosen.length) return fail(`Não há a parte ${only} nesta encomenda (há ${parts.map((p) => p.number).join(", ")}).`);
  const ids = [...new Set(chosen.flatMap((p) => p.mappingIds))];
  if (!ids.length) return fail("A PrimeFlow não deu os ids de ligação desta encomenda.");
  return { body: { mapping_ids: ids, special_request_category: SPECIAL_CATEGORY[category], description: text }, chosen, error: "" };
}

const APPROVAL = ["aberta", "aceite", "parada"];

/** Preços de uma cotação por país: menor e maior preço por unidade entre as variantes. */
function pricesByCountry(bids: Json[]): string {
  const by = new Map<string, number[]>();
  for (const b of bids) {
    const price = num(b.unit_1_price);
    if (!price) continue;
    const c = str(b.country_name) || `país ${str(b.country_id)}`;
    by.set(c, [...(by.get(c) ?? []), price]);
  }
  return [...by]
    .map(([c, ps]) => {
      const lo = Math.min(...ps);
      const hi = Math.max(...ps);
      return `${c} ${lo === hi ? eur(lo) : `${eur(lo)} a ${eur(hi)}`}`;
    })
    .join(", ");
}

function quotationLine(q: Json, approvedId: string): string {
  const fee = [num(q.fee_per_order) ? `taxa ${eur(num(q.fee_per_order))}/encomenda` : "", num(q.fee_order_in_percent) ? `taxa ${num(q.fee_order_in_percent)}%` : ""].filter(Boolean).join(", ");
  const prices = pricesByCountry(list(q.bids));
  return [
    `  [cotação ${str(q.quotation_id)}]${str(q.quotation_id) === approvedId || q.is_approved_quotation === true ? " ACEITE" : ""} ${str(q.supplier_name) || str(q.agent_supplier_name)}`,
    str(q.supplier_level) ? `nível ${str(q.supplier_level)}` : "",
    num(q.pcs_per_order) > 1 ? `${num(q.pcs_per_order)} peças por encomenda` : "",
    fee,
    str(q.dispute_rate) ? `disputas ${str(q.dispute_rate)}` : "",
    prices ? `preço/unid.: ${prices}` : "sem preços (pedir com bids)",
  ]
    .filter(Boolean)
    .join(" · ");
}

export function quoteHistoryReport(d: Json): string {
  const rows = list(d.quotation_requests);
  if (!rows.length) return "Sem cotações para esses produtos.";
  return rows
    .map((r) => {
      const approvedId = str(r.approved_quotation_id);
      const head = `[produto ${str(r.product_id)}] ${str(r.product_name)} · ${str(r.store_name)} · ronda ${str(r.round) || "?"} · ${APPROVAL[num(r.is_approved)] ?? str(r.quotation_status)}${approvedId ? ` · aceite a cotação ${approvedId}` : ""} · ${num(r.quotation_count)} cotação(ões)`;
      return [head, ...list(r.quotations).map((q) => quotationLine(q, approvedId))].join("\n");
    })
    .join("\n\n");
}

/** Encontra a cotação a aceitar no histórico e descreve a troca (preço atual contra o novo). */
export function acceptPreview(d: Json, productId: number, quotationId: number): { text: string; error: string } {
  const r = list(d.quotation_requests).find((x) => num(x.product_id) === productId);
  if (!r) return { text: "", error: `O produto ${productId} não tem cotações na PrimeFlow.` };
  const quotes = list(r.quotations);
  const q = quotes.find((x) => num(x.quotation_id) === quotationId);
  if (!q) return { text: "", error: `A cotação ${quotationId} não é do produto ${productId} (há ${quotes.map((x) => str(x.quotation_id)).join(", ") || "nenhuma"}).` };
  const approvedId = str(r.approved_quotation_id);
  if (approvedId && num(approvedId) === quotationId) return { text: "", error: `A cotação ${quotationId} já é a aceite deste produto.` };
  const current = quotes.find((x) => str(x.quotation_id) === approvedId);
  return {
    text: [
      `MEXE EM DINHEIRO: aceitar fixa o preço que passamos a pagar por cada encomenda deste produto.`,
      `[produto ${productId}] ${str(r.product_name)} (${str(r.store_name)})`,
      `Nova: ${quotationLine(q, "").trim()}`,
      current ? `Atual: ${quotationLine(current, approvedId).trim()}` : "Atual: nenhuma cotação aceite.",
    ].join("\n"),
    error: "",
  };
}

/** Resposta por produto do request-quotation e do accept-quotation. */
export function perProductReport(body: Json, done: string): string {
  const rows = list(body.data);
  if (!rows.length) return body.success === false ? `A PrimeFlow recusou: ${str(body.message) || "sem motivo"}.` : done;
  return rows.map((r) => `produto ${str(r.product_id) || "?"}: ${r.success === true || r.success === 1 ? "feito" : "NÃO feito"}${str(r.message) ? ` (${str(r.message)})` : ""}`).join("\n");
}
