import { calcNetProfit } from "@/lib/profit";

/** Uma conta de lucro já feita (buildWorkspacePnl). Os ecrãs somam-na e mostram-na; nenhum volta a calcular o lucro. */
export type PnlMoney = {
  revenue: number;
  cogs: number;
  shipping: number;
  fees: number;
  refunds: number;
  adSpend: number;
  operatingExpenses: number;
  chargebacks: number;
  netProfit: number;
  orders: number;
};

export const EMPTY_PNL: PnlMoney = {
  revenue: 0, cogs: 0, shipping: 0, fees: 0, refunds: 0, adSpend: 0, operatingExpenses: 0, chargebacks: 0, netProfit: 0, orders: 0,
};

export function sumPnl(list: PnlMoney[]): PnlMoney {
  const out = { ...EMPTY_PNL };
  for (const p of list) for (const k of Object.keys(out) as (keyof PnlMoney)[]) out[k] += p[k];
  return out;
}

export const pnlMarginPct = (p: Pick<PnlMoney, "revenue" | "netProfit">) => (p.revenue > 0 ? (p.netProfit / p.revenue) * 100 : 0);

/** Modo empresarial: o lucro líquido já tem as despesas descontadas. Tirá-las outra vez contava-as a dobrar. */
export function businessResult(p: PnlMoney) {
  return { beforeExpenses: p.netProfit + p.operatingExpenses, expenses: p.operatingExpenses, result: p.netProfit, marginPct: pnlMarginPct(p) };
}

export type ProductLine = { title: string; units: number; /** Valor da linha e custo, na moeda da loja. */ revenue: number; cost: number };
export type ProductTotals = { units: number; revenue: number; profit: number };

/**
 * Reparte uma encomenda pelos produtos, em moeda base. A taxa da UE é por pacote e reparte-se pelos artigos, como em
 * «BER por produto»; o resto reparte-se pelo valor. A soma dos produtos é o lucro da encomenda antes de anúncios.
 */
export function addOrderToProducts(
  map: Map<string, ProductTotals>,
  o: { lines: ProductLine[]; revenueBase: number; cogsBase: number | null; fx: number; feesBase: number; euFeeBase: number },
): void {
  const units = o.lines.reduce((s, l) => s + l.units, 0);
  const basis = o.lines.reduce((s, l) => s + l.revenue, 0);
  const costStore = o.lines.reduce((s, l) => s + l.cost, 0);
  for (const l of o.lines) {
    const share = basis > 0 ? l.revenue / basis : 1 / o.lines.length;
    const revenue = o.revenueBase * share;
    const productCost = o.cogsBase != null && costStore > 0 ? o.cogsBase * (l.cost / costStore) : l.cost * o.fx;
    const euFee = units > 0 ? (o.euFeeBase * l.units) / units : 0;
    const row = map.get(l.title) ?? { units: 0, revenue: 0, profit: 0 };
    row.units += l.units;
    row.revenue += revenue;
    row.profit += calcNetProfit({ revenue, cogs: productCost + euFee, shipping: 0, fees: o.feesBase * share });
    map.set(l.title, row);
  }
}
