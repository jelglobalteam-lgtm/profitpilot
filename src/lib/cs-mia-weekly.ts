/**
 * Acompanhamento semanal da Mia (imposto aduaneiro da UE): o que se encomendou e pagou por loja, as faturas que
 * chegaram, as recargas enviadas e se ela as creditou, e o saldo no fim de cada semana. Só leitura, sem ações.
 * Semanas de segunda a domingo, em hora de Lisboa.
 */

export type WeeklyInvoice = { number: string; issueDate: string; storeName: string; amount: number; quantity: number | null };
export type WeeklyAnnounced = { number: string; at: string };
export type WeeklyPayment = { date: string; usd: number; credited: { at: string; eur: number } | null };
export type WeeklyLedger = { at: string; stated: number };

export type MiaWeekStore = { store: string; orders: number; tax: number; invoices: number };
export type MiaWeek = {
  /** Segunda-feira da semana (AAAA-MM-DD). */
  start: string;
  end: string;
  stores: MiaWeekStore[];
  orders: number;
  tax: number;
  /** Faturas anunciadas pela Mia nessa semana e quantas já chegaram em PDF. */
  announced: number;
  received: number;
  payments: { date: string; usd: number; status: "creditada" | "por_creditar"; eur: number | null; creditedAt: string | null }[];
  /** Último saldo escrito pela Mia nessa semana (ou o mais recente antes dela). */
  /** `estimated`: soma o que entrou depois da última conta dela (só na semana em curso). */
  balance: { at: string; stated: number; estimated?: boolean } | null;
};

const lisbonDay = (iso: string) => new Date(iso).toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
function mondayOf(day: string): string {
  const d = new Date(`${day}T12:00:00Z`);
  const dow = (d.getUTCDay() + 6) % 7;
  d.setUTCDate(d.getUTCDate() - dow);
  return d.toISOString().slice(0, 10);
}
const addDays = (day: string, n: number) => {
  const d = new Date(`${day}T12:00:00Z`);
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
};
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function miaWeeklyTimeline(input: {
  invoices: WeeklyInvoice[];
  announced: WeeklyAnnounced[];
  payments: WeeklyPayment[];
  ledger: WeeklyLedger[];
  /** Lojas acompanhadas, pela ordem a mostrar (identificador → nome). As outras juntam-se em "Outras lojas". */
  stores: { id: string; name: string }[];
  weeks: number;
  now: number;
}): MiaWeek[] {
  const today = lisbonDay(new Date(input.now).toISOString());
  const firstWeek = addDays(mondayOf(today), -7 * (input.weeks - 1));
  const known = new Map(input.stores.map((s) => [s.id, s.name]));
  const ledger = [...input.ledger].sort((a, b) => a.at.localeCompare(b.at));
  const received = new Set(input.invoices.map((i) => i.number.toUpperCase()));
  const out: MiaWeek[] = [];
  for (let w = 0; w < input.weeks; w++) {
    const start = addDays(firstWeek, 7 * w);
    const end = addDays(start, 6);
    const inWeek = (day: string) => day >= start && day <= end;
    const inv = input.invoices.filter((i) => inWeek(i.issueDate.slice(0, 10)));
    const per = new Map<string, MiaWeekStore>();
    for (const s of input.stores) per.set(s.name, { store: s.name, orders: 0, tax: 0, invoices: 0 });
    for (const i of inv) {
      const name = known.get(i.storeName) ?? "Outras lojas";
      const row = per.get(name) ?? { store: name, orders: 0, tax: 0, invoices: 0 };
      row.orders += i.quantity ?? 0;
      row.tax = round2(row.tax + i.amount);
      row.invoices += 1;
      per.set(name, row);
    }
    const stores = [...per.values()].filter((s) => s.invoices > 0 || known.size === 0 || input.stores.some((k) => k.name === s.store));
    const ann = input.announced.filter((a) => inWeek(lisbonDay(a.at)));
    const pays = input.payments
      .filter((p) => inWeek(p.date))
      .map((p) => ({
        date: p.date,
        usd: p.usd,
        status: p.credited ? ("creditada" as const) : ("por_creditar" as const),
        eur: p.credited?.eur ?? null,
        creditedAt: p.credited?.at ?? null,
      }));
    const upTo = ledger.filter((l) => lisbonDay(l.at) <= end);
    const last = upTo[upTo.length - 1];
    out.push({
      start,
      end,
      stores,
      orders: stores.reduce((s, x) => s + x.orders, 0),
      tax: round2(stores.reduce((s, x) => s + x.tax, 0)),
      announced: ann.length,
      received: ann.filter((a) => [...received].some((r) => r.startsWith(a.number.toUpperCase()))).length,
      payments: pays,
      balance: last ? { at: last.at, stated: last.stated } : null,
    });
  }
  return out.reverse();
}
