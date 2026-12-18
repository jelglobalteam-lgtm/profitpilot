/**
 * Análise BER por produto (cálculo puro, sem acesso à BD).
 *
 * Quatro leituras do BER, todas com o mesmo custo de produto. A taxa UE é por
 * encomenda: nos blocos de preço conta inteira em cada artigo (5 €), nos blocos
 * reais conta o que se paga de facto, repartido pelas unidades do dia:
 *  - Prime + UE   → preço anunciado ÷ (preço anunciado − custo − taxa UE)
 *  - Real         → preço pago ÷ (preço pago − custo − taxa UE − taxas pagamento)
 *  - Anunciado    → preço anunciado ÷ (preço anunciado − custo − taxa UE − taxas pagamento)
 *  - Real + fee   → preço pago ÷ (preço pago − custo − taxa UE − taxas − comissão agência)
 *
 * Taxas de pagamento e comissão de agência não existem ao produto: repartem-se
 * pela faturação de cada produto. A taxa UE do dia reparte-se pelas unidades.
 */

export type BerAnalysisLineInput = {
  /** Chave de agrupamento (productId ou título). */
  key: string;
  title: string;
  units: number;
  /** Faturação efectiva (preço pago, já com descontos), moeda base. */
  paidRevenue: number;
  /** Preço de tabela no momento da venda × unidades, moeda base. */
  listRevenueAtSale: number;
  /** Preço anunciado hoje na loja × unidades, moeda base. */
  currentListRevenue: number;
  /** Custo de produto (fornecedor) das unidades, moeda base. */
  productCost: number;
  /** Taxa UE que se paga de facto (por encomenda), repartida pelas unidades, moeda base. */
  euFee: number;
  /** Taxa UE da regra de preço: inteira em cada unidade (a encomenda pode ter só uma), moeda base. */
  ruleEuFee?: number;
  /** Taxas de pagamento atribuídas, moeda base. */
  paymentFees: number;
};

export type BerAnalysisInput = {
  lines: BerAnalysisLineInput[];
  orders: number;
  /** Gasto em anúncios sem fee, moeda base (null = sem registo). */
  adSpend: number | null;
  /** Comissão de agência / fee extra, moeda base. */
  agencyFee: number;
};

export type BerAnalysisRow = {
  key: string;
  title: string;
  units: number;
  unitCost: number;
  unitEuFee: number;
  /** Taxa UE por unidade usada nos blocos de preço (Prime + UE e Anunciado). */
  unitRuleEuFee: number;
  /** Bloco «Prime + UE» (preço anunciado, sem taxas de pagamento). */
  primeUe: { price: number; margin: number; ber: number | null };
  /** Bloco «Real» (preço pago pelo cliente). */
  real: {
    price: number;
    fees: number;
    margin: number;
    marginPct: number | null;
    ber: number | null;
  };
  /** Bloco «Anunciado» (preço anunciado hoje na loja). */
  listed: {
    price: number;
    fees: number;
    margin: number;
    marginPct: number | null;
    ber: number | null;
  };
  /** Bloco «Real + comissão agência». */
  realWithAgency: {
    agencyFee: number;
    margin: number;
    marginPct: number | null;
    ber: number | null;
  };
};

export type BerAnalysisTotals = {
  orders: number;
  units: number;
  revenue: number;
  productCost: number;
  euFees: number;
  ruleEuFees: number;
  paymentFees: number;
  /** Faturação − custo − taxa UE − taxas pagamento. */
  grossMargin: number;
  grossMarginPct: number | null;
  currentListRevenue: number;
  primeUeMargin: number;
  berPrimeUe: number | null;
  berReal: number | null;
  listedFees: number;
  listedMargin: number;
  listedMarginPct: number | null;
  berListed: number | null;
  realWithAgencyMargin: number;
  realWithAgencyMarginPct: number | null;
  berRealWithAgency: number | null;
  adSpend: number | null;
  agencyFee: number;
  /** Faturação ÷ gasto em anúncios (sem fee). */
  roas: number | null;
  /** ROAS mínimo para lucro: BER real × (1 + comissão ÷ gasto). */
  roasBreakEven: number | null;
  /** Margem bruta − anúncios − comissão. */
  result: number;
};

export type BerAnalysis = {
  rows: BerAnalysisRow[];
  totals: BerAnalysisTotals;
};

function ber(price: number, margin: number): number | null {
  if (price <= 0 || margin <= 0) return null;
  return price / margin;
}

function pct(part: number, total: number): number | null {
  return total > 0 ? (part / total) * 100 : null;
}

export function computeBerAnalysis(input: BerAnalysisInput): BerAnalysis {
  const merged = new Map<string, BerAnalysisLineInput>();
  for (const l of input.lines) {
    if (l.units <= 0) continue;
    const prev = merged.get(l.key);
    if (!prev) {
      merged.set(l.key, { ...l });
      continue;
    }
    prev.units += l.units;
    prev.paidRevenue += l.paidRevenue;
    prev.listRevenueAtSale += l.listRevenueAtSale;
    prev.currentListRevenue += l.currentListRevenue;
    prev.productCost += l.productCost;
    prev.ruleEuFee = (prev.ruleEuFee ?? prev.euFee) + (l.ruleEuFee ?? l.euFee);
    prev.euFee += l.euFee;
    prev.paymentFees += l.paymentFees;
  }

  const products = [...merged.values()];
  const revenue = products.reduce((s, p) => s + p.paidRevenue, 0);
  const agencyFee = Math.max(0, input.agencyFee);

  const rows: BerAnalysisRow[] = products.map((p) => {
    const u = p.units;
    const unitCost = p.productCost / u;
    const unitEuFee = p.euFee / u;
    const unitRuleEuFee = (p.ruleEuFee ?? p.euFee) / u;
    const paid = p.paidRevenue / u;
    const listed =
      (p.currentListRevenue > 0 ? p.currentListRevenue : p.listRevenueAtSale) /
      u;
    const feeRate = p.paidRevenue > 0 ? p.paymentFees / p.paidRevenue : 0;

    const realFees = p.paymentFees / u;
    const realMargin = paid - unitCost - unitEuFee - realFees;

    const listedFees = listed * feeRate;
    const listedMargin = listed - unitCost - unitRuleEuFee - listedFees;

    const primeUeMargin = listed - unitCost - unitRuleEuFee;

    const agencyShare = revenue > 0 ? p.paidRevenue / revenue : 0;
    const unitAgency = (agencyFee * agencyShare) / u;
    const agencyMargin = realMargin - unitAgency;

    return {
      key: p.key,
      title: p.title,
      units: u,
      unitCost,
      unitEuFee,
      unitRuleEuFee,
      primeUe: {
        price: listed,
        margin: primeUeMargin,
        ber: ber(listed, primeUeMargin),
      },
      real: {
        price: paid,
        fees: realFees,
        margin: realMargin,
        marginPct: pct(realMargin, paid),
        ber: ber(paid, realMargin),
      },
      listed: {
        price: listed,
        fees: listedFees,
        margin: listedMargin,
        marginPct: pct(listedMargin, listed),
        ber: ber(listed, listedMargin),
      },
      realWithAgency: {
        agencyFee: unitAgency,
        margin: agencyMargin,
        marginPct: pct(agencyMargin, paid),
        ber: ber(paid, agencyMargin),
      },
    };
  });

  rows.sort(
    (a, b) =>
      b.units - a.units || b.real.price * b.units - a.real.price * a.units,
  );

  const sum = (f: (r: BerAnalysisRow) => number) =>
    rows.reduce((s, r) => s + f(r) * r.units, 0);

  const units = rows.reduce((s, r) => s + r.units, 0);
  const productCost = sum((r) => r.unitCost);
  const euFees = sum((r) => r.unitEuFee);
  const ruleEuFees = sum((r) => r.unitRuleEuFee);
  const paymentFees = sum((r) => r.real.fees);
  const grossMargin = revenue - productCost - euFees - paymentFees;
  const currentListRevenue = sum((r) => r.listed.price);
  const primeUeMargin = currentListRevenue - productCost - ruleEuFees;
  const listedFees = sum((r) => r.listed.fees);
  const listedMargin = currentListRevenue - productCost - ruleEuFees - listedFees;
  const realWithAgencyMargin = grossMargin - agencyFee;

  const adSpend = input.adSpend;
  const berReal = ber(revenue, grossMargin);
  const roas = adSpend != null && adSpend > 0 ? revenue / adSpend : null;
  const agencyRate = adSpend != null && adSpend > 0 ? agencyFee / adSpend : 0;
  const roasBreakEven = berReal != null ? berReal * (1 + agencyRate) : null;

  return {
    rows,
    totals: {
      orders: input.orders,
      units,
      revenue,
      productCost,
      euFees,
      ruleEuFees,
      paymentFees,
      grossMargin,
      grossMarginPct: pct(grossMargin, revenue),
      currentListRevenue,
      primeUeMargin,
      berPrimeUe: ber(currentListRevenue, primeUeMargin),
      berReal,
      listedFees,
      listedMargin,
      listedMarginPct: pct(listedMargin, currentListRevenue),
      berListed: ber(currentListRevenue, listedMargin),
      realWithAgencyMargin,
      realWithAgencyMarginPct: pct(realWithAgencyMargin, revenue),
      berRealWithAgency: ber(revenue, realWithAgencyMargin),
      adSpend,
      agencyFee,
      roas,
      roasBreakEven,
      result: grossMargin - (adSpend ?? 0) - agencyFee,
    },
  };
}
