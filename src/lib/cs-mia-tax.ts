import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";

/**
 * Imposto UE da Mia conferido a partir da conversa (função pura).
 *
 * Desde 13/11/2026 cada fatura traz na conversa o número, o valor e a lista de
 * encomendas. É a fonte mais completa: os PDFs só têm o intervalo e dependem de
 * alguém os importar. A tarifa é por encomenda (não por artigo nem por pacote).
 */

export type MiaLine = { at: Date; text: string };

export type TaxStore = { key: string; name: string; euTax: boolean };
export type TaxOrder = { store: string; number: number; date: Date; shipped: boolean };

export type TaxInvoice = {
  number: string;
  at: Date;
  amount: number;
  /** Encomendas distintas da lista (vazio = a fatura veio sem lista). */
  orders: number[];
  store: string | null;
  /** Encomendas que já tinham sido cobradas noutra fatura. */
  repeated: number[];
  /** Valor cobrado a mais por causa das repetidas (já com os descontos dela). */
  extra: number;
  /** Valor acima de tarifa × encomendas. */
  above: number;
};

export type MiaTaxReport = {
  invoices: TaxInvoice[];
  total: number;
  extraTotal: number;
  repeatedOrders: number;
  withoutList: TaxInvoice[];
  balance: { value: number; at: Date } | null;
  /** Contas de saldo da Mia que não batem certo. */
  balanceErrors: { at: Date; text: string; stated: number; computed: number }[];
  /** Encomendas UE expedidas que não aparecem em nenhuma lista. */
  unlisted: { store: string; number: number }[];
  /** Encomendas que cabem nas faturas sem lista (valor ÷ tarifa). */
  unlistedCapacity: number;
  coveredUntil: Date | null;
};

/** Primeira fatura com lista de encomendas na conversa. */
export const MIA_LISTS_FROM = "2026-11-13";

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
const toNum = (s: string) => Number(s.replace(",", "."));
const dayKey = (d: Date) => d.toISOString().slice(0, 10);

const INVOICE = /Invoice\s*Number\s*[:：]?\s*(WWLLY\d{8}[A-Z]\d{1,3})(?:-TPB)?/i;
const AMOUNT = /Total\s*Amount\s*[:：]?\s*€?\s*(\d+(?:[.,]\d{1,2})?)/i;

export function parseOrderList(body: string): number[] {
  const out = new Set<number>();
  for (const m of body.matchAll(/(?<![\d#])#?(\d{4,6})(?:-[A-Z](?:-\d{1,2})?)?(?![\d-])/g)) {
    out.add(Number(m[1]));
  }
  return [...out].sort((a, b) => a - b);
}

/** Resultado de uma conta simples do género "100.1*2+10.05-35" (só + - *). */
export function evalBalance(expr: string): number | null {
  const clean = expr.replace(/[€*\s]/g, (c) => (c === "*" ? "*" : "")).replace(/,/g, ".");
  if (!/^-?\d+(\.\d+)?([+\-*]\d+(\.\d+)?)*$/.test(clean)) return null;
  let total = 0;
  for (const term of clean.match(/[+-]?[^+-]+/g) ?? []) {
    const sign = term.startsWith("-") ? -1 : 1;
    const v = term.replace(/^[+-]/, "").split("*").reduce((p, f) => p * Number(f), 1);
    if (!Number.isFinite(v)) return null;
    total += sign * v;
  }
  return round2(total);
}

export function parseMiaBalances(lines: MiaLine[]) {
  const out: { at: Date; text: string; stated: number; computed: number | null }[] = [];
  for (const l of lines) {
    if (out.some((o) => o.at.getTime() === l.at.getTime())) continue;
    const m = /All\s*left\s*[:：]?\s*([^\n=]*)=\s*[*€\s]*(-?\d+(?:[.,]\d{1,2})?)/i.exec(l.text);
    if (!m) continue;
    out.push({
      at: l.at,
      text: m[0].replace(/\s+/g, " ").trim(),
      stated: toNum(m[2]),
      computed: evalBalance(m[1]),
    });
  }
  return out;
}

type Parsed = { number: string; at: Date; amount: number; orders: number[] };

export function parseMiaTaxInvoices(lines: MiaLine[]): Parsed[] {
  const out: Parsed[] = [];
  for (const l of [...lines].sort((a, b) => a.at.getTime() - b.at.getTime())) {
    const n = INVOICE.exec(l.text);
    const a = AMOUNT.exec(l.text);
    if (!n || !a) continue;
    const number = n[1].toUpperCase();
    const amount = toNum(a[1]);
    const orders = parseOrderList(l.text.slice(n.index + n[0].length));
    // Mensagem repetida: mesmo número e valor. O mesmo número com outro valor é
    // outra fatura (já aconteceu).
    const same = out.find((o) => o.number === number && o.amount === amount);
    if (same) {
      if (!same.orders.length) same.orders = orders;
      continue;
    }
    out.push({ number, at: l.at, amount, orders });
  }
  return out;
}

const MAX_AGE_DAYS = 60;

/** Loja da encomenda: existe com esse número e é recente; 0 € só na loja sem taxa UE. */
function storeFor(inv: Parsed, stores: TaxStore[], index: Map<string, TaxOrder>): string | null {
  const votes = new Map<string, number>();
  for (const n of inv.orders) {
    for (const s of stores) {
      const o = index.get(`${s.key}:${n}`);
      if (!o) continue;
      const age = (inv.at.getTime() - o.date.getTime()) / 86_400_000;
      if (age < -1 || age > MAX_AGE_DAYS) continue;
      if (inv.amount === 0 ? s.euTax : !s.euTax) continue;
      votes.set(s.key, (votes.get(s.key) ?? 0) + 1 + 1 / (2 + Math.max(0, age)));
    }
  }
  return [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null;
}

export function buildMiaTaxReport(input: {
  lines: MiaLine[];
  stores: TaxStore[];
  orders: TaxOrder[];
  coveredUntil?: Date | null;
}): MiaTaxReport {
  const index = new Map(input.orders.map((o) => [`${o.store}:${o.number}`, o]));
  const charged = new Map<string, string>();
  const seen = new Set<string>();

  const invoices: TaxInvoice[] = parseMiaTaxInvoices(input.lines).map((inv) => {
    const store = inv.orders.length ? storeFor(inv, input.stores, index) : null;
    const fee = euCustomsFeePerOrderEurForDay(dayKey(inv.at));
    const repeated: number[] = [];
    for (const n of inv.orders) {
      const k = `${store ?? "?"}:${n}`;
      seen.add(k);
      if (inv.amount <= 0) continue;
      if (charged.has(k)) repeated.push(n);
      else charged.set(k, inv.number);
    }
    const due = inv.orders.length * fee;
    const discounted = Math.max(0, due - inv.amount);
    const hasList = inv.orders.length > 0;
    return {
      ...inv,
      store,
      repeated,
      extra: round2(Math.max(0, repeated.length * fee - discounted)),
      above: hasList ? round2(Math.max(0, inv.amount - due)) : 0,
    };
  });

  const balances = parseMiaBalances(
    [...input.lines].sort((a, b) => a.at.getTime() - b.at.getTime()),
  );
  const last = balances.at(-1) ?? null;

  const withoutList = invoices.filter(
    (i) => !i.orders.length && i.amount > 0 && dayKey(i.at) >= MIA_LISTS_FROM,
  );
  const lastInvoiceAt = invoices.filter((i) => i.orders.length).at(-1)?.at ?? null;
  const euStores = new Set(input.stores.filter((s) => s.euTax).map((s) => s.key));
  const firstListed = new Map<string, number>();
  for (const i of invoices) {
    if (!i.store || !i.orders.length || dayKey(i.at) < MIA_LISTS_FROM) continue;
    firstListed.set(i.store, Math.min(firstListed.get(i.store) ?? Infinity, i.orders[0]));
  }
  const unlisted = input.orders
    .filter(
      (o) =>
        o.shipped &&
        euStores.has(o.store) &&
        o.number >= (firstListed.get(o.store) ?? Infinity) &&
        lastInvoiceAt != null &&
        // Margem de 4 dias: a fatura sai no dia em que a encomenda é processada.
        lastInvoiceAt.getTime() - o.date.getTime() > 4 * 86_400_000 &&
        !seen.has(`${o.store}:${o.number}`),
    )
    .map(({ store, number }) => ({ store, number }))
    .sort((a, b) => a.store.localeCompare(b.store) || a.number - b.number);

  return {
    invoices: [...invoices].reverse(),
    total: round2(invoices.reduce((s, i) => s + i.amount, 0)),
    extraTotal: round2(invoices.reduce((s, i) => s + i.extra, 0)),
    repeatedOrders: invoices.reduce((s, i) => s + i.repeated.length, 0),
    withoutList,
    balance: last ? { value: last.stated, at: last.at } : null,
    balanceErrors: balances
      .filter((b) => b.computed != null && Math.abs(b.computed - b.stated) > 0.05)
      .map((b) => ({ at: b.at, text: b.text, stated: b.stated, computed: b.computed as number })),
    unlisted,
    unlistedCapacity: withoutList.reduce(
      (s, i) => s + Math.round(i.amount / euCustomsFeePerOrderEurForDay(dayKey(i.at))),
      0,
    ),
    coveredUntil: input.coveredUntil ?? null,
  };
}
