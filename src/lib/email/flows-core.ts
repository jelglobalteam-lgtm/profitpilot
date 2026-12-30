import { addDaysToDateKey } from "@/lib/store-timezone";

/** Dias de emails que se guardam e se voltam a pedir por inteiro em cada atualização. */
export const EMAIL_DAYS = 90;
const LIMIT = 1000;

/** Visitas que chegaram por um link de um email da Shopify, por dia e por email. */
export const EMAIL_VISITS_QUERY = `FROM sessions SHOW sessions, sessions_that_reached_checkout, sessions_that_completed_checkout WHERE utm_source = 'shopify_email' GROUP BY day, utm_campaign SINCE -${EMAIL_DAYS}d UNTIL today ORDER BY day DESC LIMIT ${LIMIT}`;
/** Encomendas cuja última visita veio de um email da Shopify. */
export const EMAIL_ORDERS_QUERY = `FROM sales SHOW orders, net_sales WHERE order_utm_source = 'shopify_email' GROUP BY day, order_utm_campaign, order_id SINCE -${EMAIL_DAYS}d UNTIL today ORDER BY day DESC LIMIT ${LIMIT}`;
/** Checkouts de toda a loja, para saber quantos ficaram a meio. */
export const CHECKOUTS_QUERY = `FROM sessions SHOW sessions_that_reached_checkout, sessions_that_completed_checkout GROUP BY day SINCE -${EMAIL_DAYS}d UNTIL today ORDER BY day DESC LIMIT ${LIMIT}`;

/**
 * Emails enviados pelo Shopify Messaging, por dia e por email. «Messaging» é o nome da app dentro da Shopify.
 * A tabela só está documentada a partir da versão 2026-04, por isso o pedido leva a sua própria versão.
 */
export const EMAIL_SENDS_QUERY = `FROM marketing_engagements SHOW engagements_sends, engagements_unique_clicks, engagements_complaints, engagements_unsubscribes WHERE marketing_app_name = 'Messaging' GROUP BY day, marketing_activity_id, marketing_activity_title SINCE -${EMAIL_DAYS}d UNTIL today ORDER BY day DESC LIMIT ${LIMIT}`;
export const EMAIL_SENDS_API_VERSION = "2026-10";

export type EmailSendDay = { day: string; /** O mesmo número que vai no fim do `utm_campaign`. */ id: string; title: string; sends: number; clicks: number; complaints: number; unsubscribes: number };
export type EmailVisitDay = { day: string; campaign: string; visits: number; checkouts: number; completed: number };
export type EmailOrder = { day: string; campaign: string; orderId: string; netSales: number };
export type CheckoutDay = { day: string; reached: number; completed: number };

type Row = Record<string, unknown>;
const num = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
const text = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const dayOf = (v: unknown) => /^\d{4}-\d{2}-\d{2}/.exec(text(v))?.[0] ?? null;
const rowsOf = (rows: unknown): Row[] => (Array.isArray(rows) ? rows.filter((r): r is Row => Boolean(r) && typeof r === "object" && !Array.isArray(r)) : []);

export function parseVisits(rows: unknown): EmailVisitDay[] {
  return rowsOf(rows).flatMap((r) => {
    const day = dayOf(r.day);
    if (!day) return [];
    return [{ day, campaign: text(r.utm_campaign), visits: num(r.sessions), checkouts: num(r.sessions_that_reached_checkout), completed: num(r.sessions_that_completed_checkout) }];
  });
}

export function parseSends(rows: unknown): EmailSendDay[] {
  return rowsOf(rows).flatMap((r) => {
    const day = dayOf(r.day);
    const id = orderNumber(text(r.marketing_activity_id));
    if (!day || !id) return [];
    return [{ day, id, title: text(r.marketing_activity_title), sends: num(r.engagements_sends), clicks: num(r.engagements_unique_clicks), complaints: num(r.engagements_complaints), unsubscribes: num(r.engagements_unsubscribes) }];
  });
}

/**
 * Uma encomenda aparece outra vez no dia de um reembolso: junta-se tudo no dia da compra. Um reembolso de
 * uma compra com mais de 90 dias vem sozinho, com 0 encomendas, e não conta.
 */
export function parseOrders(rows: unknown): EmailOrder[] {
  const byId = new Map<string, EmailOrder>();
  const bought = new Set<string>();
  for (const r of rowsOf(rows)) {
    const day = dayOf(r.day);
    const orderId = orderNumber(text(r.order_id));
    if (!day || !orderId) continue;
    if (num(r.orders) > 0) bought.add(orderId);
    const seen = byId.get(orderId);
    if (!seen) byId.set(orderId, { day, campaign: text(r.order_utm_campaign), orderId, netSales: num(r.net_sales) });
    else {
      seen.netSales += num(r.net_sales);
      if (day < seen.day) seen.day = day;
    }
  }
  return [...byId.values()].filter((o) => bought.has(o.orderId));
}

export function parseCheckouts(rows: unknown): CheckoutDay[] {
  return rowsOf(rows).flatMap((r) => {
    const day = dayOf(r.day);
    return day ? [{ day, reached: num(r.sessions_that_reached_checkout), completed: num(r.sessions_that_completed_checkout) }] : [];
  });
}

/** «gid://shopify/Order/123» e «123» são a mesma encomenda. */
export const orderNumber = (id: string) => /(\d+)$/.exec(id)?.[1] ?? "";

/** A Shopify junta o número interno ao assunto: «Assunto_180400000001». */
export const campaignName = (campaign: string) => campaign.replace(/_\d{6,}$/, "").trim() || "Email sem nome";

/** O email a que o link pertence. O assunto pode mudar a meio; o número não. */
const campaignKey = (campaign: string) => /_(\d{6,})$/.exec(campaign)?.[1] ?? campaign;

export type FlowKind = "checkout" | "carrinho" | "produto" | "boas_vindas" | "clientes_antigos" | "outro";
export const FLOW_KIND_LABEL: Record<FlowKind, string> = {
  checkout: "Checkout abandonado",
  carrinho: "Carrinho abandonado",
  produto: "Produto visto",
  boas_vindas: "Boas-vindas",
  clientes_antigos: "Clientes antigos",
  outro: "Outro email",
};

const KIND_WORDS: [FlowKind, RegExp][] = [
  ["checkout", /complet\w* (il tuo|your|a sua|la tua|votre|tu) (ordine|order|encomenda|acquisto|purchase|commande|pedido)|checkout|bestellung ab/i],
  ["carrinho", /carrello|\bcart\b|carrinho|warenkorb|panier|carrito/i],
  ["produto", /riprendi da dove|pick up where|still interested|ancora interessat|left off|hai visto/i],
  ["boas_vindas", /benvenut|welcome|bem-vind|willkommen|bienvenu/i],
  ["clientes_antigos", /ci manchi|miss you|saudades|vermissen|manques/i],
];

/** A Shopify não diz de que automação vem o link; deduz-se pelo assunto do email. */
export const flowKind = (campaign: string): FlowKind => KIND_WORDS.find(([, re]) => re.test(campaignName(campaign)))?.[0] ?? "outro";

/** Margem de uma encomenda na moeda da app; `null` quando falta o custo dos produtos. */
export type OrderMoney = { revenue: number; margin: number | null };

type OrderAmounts = {
  netRevenue?: number | null;
  cogs?: number | null;
  fees?: number | null;
  manualCogs?: number | null;
  amountsBase?: { netRevenue?: number | null; cogs?: number | null; fees?: number | null } | null;
};

/** As mesmas regras das métricas: custo manual primeiro e portes de fora. Com o custo por dia não há margem por encomenda. */
export function orderMoney(o: OrderAmounts, cogsMode: string | null | undefined): OrderMoney {
  const base = o.amountsBase;
  const revenue = base?.netRevenue ?? o.netRevenue ?? 0;
  const cost = cogsMode === "day" ? 0 : ((cogsMode === "order" ? o.manualCogs : null) ?? (base?.cogs || o.cogs) ?? 0);
  return { revenue, margin: cost > 0 ? revenue - cost - (base?.fees ?? o.fees ?? 0) : null };
}

export type FlowRow = {
  campaign: string;
  name: string;
  kind: FlowKind;
  /** `null` quando a Shopify não deu os envios. */
  sent: number | null;
  visits: number;
  orders: number;
  /** `null` quando a app ainda não tem nenhuma das encomendas deste email. */
  revenue: number | null;
  /** Só com o custo de todas as encomendas conhecido. */
  margin: number | null;
  lastSent: string | null;
};

export type EmailBoard = { flows: FlowRow[]; /** `null` quando a Shopify não deu os envios. */ sent: number | null; complaints: number; unsubscribes: number; visits: number; orders: number; revenue: number; margin: number | null; /** Encomendas que a app ainda não tem: contam no número, não nas vendas. */ unknownOrders: number };

export function buildBoard(visits: readonly EmailVisitDay[], orders: readonly EmailOrder[], money: ReadonlyMap<string, OrderMoney>, inPeriod: (day: string) => boolean, sends: readonly EmailSendDay[] = []): EmailBoard {
  // Uma lista vazia tanto pode ser «não enviou» como «não se conseguiu ler»: não se afirma zero.
  const known = sends.length > 0;
  const flows = new Map<string, FlowRow>();
  const flow = (campaign: string) => {
    const key = campaignKey(campaign);
    let f = flows.get(key);
    if (!f) flows.set(key, (f = { campaign: key, name: campaignName(campaign), kind: flowKind(campaign), sent: known ? 0 : null, visits: 0, orders: 0, revenue: null, margin: 0, lastSent: null }));
    return f;
  };
  let complaints = 0;
  let unsubscribes = 0;
  // Primeiro os envios: trazem o assunto atual do email.
  for (const s of sends) {
    if (!inPeriod(s.day)) continue;
    complaints += s.complaints;
    unsubscribes += s.unsubscribes;
    if (s.sends <= 0) continue;
    const f = flow(`${s.title}_${s.id}`);
    f.sent = (f.sent ?? 0) + s.sends;
    if (!f.lastSent || s.day > f.lastSent) f.lastSent = s.day;
  }
  for (const v of visits) {
    if (!inPeriod(v.day) || v.visits <= 0) continue;
    const f = flow(v.campaign);
    f.visits += v.visits;
  }
  let unknownOrders = 0;
  for (const o of orders) {
    if (!inPeriod(o.day)) continue;
    const f = flow(o.campaign);
    f.orders += 1;
    const m = money.get(o.orderId);
    if (!m) unknownOrders += 1;
    if (m) f.revenue = (f.revenue ?? 0) + m.revenue;
    f.margin = f.margin === null || !m || m.margin === null ? null : f.margin + m.margin;
  }
  for (const f of flows.values()) if (f.orders === 0) f.revenue = 0;
  const list = [...flows.values()].sort((a, b) => (b.revenue ?? 0) - (a.revenue ?? 0) || b.orders - a.orders || (b.sent ?? 0) - (a.sent ?? 0) || b.visits - a.visits);
  return {
    flows: list,
    sent: known ? list.reduce((s, f) => s + (f.sent ?? 0), 0) : null,
    complaints,
    unsubscribes,
    visits: list.reduce((s, f) => s + f.visits, 0),
    orders: list.reduce((s, f) => s + f.orders, 0),
    revenue: list.reduce((s, f) => s + (f.revenue ?? 0), 0),
    margin: list.some((f) => f.margin === null) ? null : list.reduce((s, f) => s + (f.margin ?? 0), 0),
    unknownOrders,
  };
}

export type EmailWarning = { id: string; title: string; text: string };

/** Quietos há esta quantidade de dias completos. */
const QUIET_DAYS = 7;
const BEFORE_DAYS = 28;
/** Um fluxo automático traz gente em muitos dias; uma campanha única, só em dois ou três. */
const MIN_ACTIVE_DAYS = 8;
/** Com três visitas esperadas ou mais, uma semana a zero já quase nunca é acaso. */
const MIN_EXPECTED = 3;
const CHECKOUT_DAYS = 14;
const MIN_ABANDONED = 200;

/**
 * Vigia: a Shopify pode mostrar uma automação «Ativa» que não envia nada (por exemplo, com o email em
 * rascunho). Vê-se quando ninguém chega à loja por esse email e a Shopify também não diz que o enviou.
 */
export function emailWarnings(visits: readonly EmailVisitDay[], checkouts: readonly CheckoutDay[], today: string, sends: readonly EmailSendDay[] = []): EmailWarning[] {
  // Sem nenhuma visita por email em 90 dias, a loja não usa os emails da Shopify: nada a vigiar.
  if (!visits.some((v) => v.visits > 0)) return [];
  const back = (n: number) => addDaysToDateKey(today, -n, "UTC");
  const out: EmailWarning[] = [];

  const quietFrom = back(QUIET_DAYS);
  const sending = sends.filter((s) => s.day >= quietFrom && s.sends > 0);
  const beforeFrom = back(QUIET_DAYS + BEFORE_DAYS);
  const byCampaign = new Map<string, { before: number; days: Set<string>; recent: number }>();
  for (const v of visits) {
    if (v.visits <= 0 || v.day < beforeFrom) continue;
    const c = byCampaign.get(v.campaign) ?? { before: 0, days: new Set<string>(), recent: 0 };
    if (v.day >= quietFrom) c.recent += v.visits;
    else {
      c.before += v.visits;
      c.days.add(v.day);
    }
    byCampaign.set(v.campaign, c);
  }
  for (const [campaign, c] of byCampaign) {
    const expected = (c.before / BEFORE_DAYS) * QUIET_DAYS;
    if (c.recent > 0 || c.days.size < MIN_ACTIVE_DAYS || expected < MIN_EXPECTED || sending.some((s) => s.id === campaignKey(campaign))) continue;
    out.push({
      id: `parado-${campaign}`,
      title: `O email «${campaignName(campaign)}» parou`,
      text: `Trazia cerca de ${Math.round(expected)} visitas por semana e há ${QUIET_DAYS} dias que não traz nenhuma. Veja na Shopify, em Messaging, Automatizações, se está ativo e se o email não ficou em rascunho. Se o desligou de propósito, ignore.`,
    });
  }

  const from = back(CHECKOUT_DAYS);
  const abandoned = checkouts.filter((d) => d.day >= from && d.day < today).reduce((s, d) => s + Math.max(0, d.reached - d.completed), 0);
  const checkoutSending = sending.some((s) => flowKind(s.title) === "checkout");
  const rescued = visits.some((v) => v.day >= from && v.visits > 0 && flowKind(v.campaign) === "checkout");
  if (abandoned >= MIN_ABANDONED && !rescued && !checkoutSending && !out.some((w) => flowKind(w.id.slice("parado-".length)) === "checkout")) {
    out.push({
      id: "checkout",
      title: "O email de checkout abandonado não traz ninguém de volta",
      text: `Nos últimos ${CHECKOUT_DAYS} dias, ${abandoned} visitas chegaram ao checkout sem comprar e nenhuma voltou por esse email. Veja na Shopify, em Messaging, Automatizações, se está ativo e se o email não ficou em rascunho.`,
    });
  }
  return out;
}
