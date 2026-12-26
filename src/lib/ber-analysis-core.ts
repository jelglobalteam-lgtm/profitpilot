/**
 * Análise BER por produto (cálculo puro, sem acesso à BD).
 *
 * Quatro leituras do BER, todas com o mesmo custo de produto:
 *  - Produto + UE  → preço de hoje ÷ (preço de hoje − custo − taxa UE)
 *  - Real          → preço pago ÷ (preço pago − custo − taxa UE − taxas pagamento)
 *  - Preço de hoje → preço de hoje ÷ (preço de hoje − custo − taxa UE − taxas pagamento)
 *  - Real + agência → preço pago ÷ (preço pago − custo − taxa UE − taxas − comissão)
 *
 * A taxa UE é por pacote (encomenda) e reparte-se pelos artigos dessa encomenda, porque foi isso
 * que se pagou. A exceção é «Produto + UE», o BER da regra de preço: aí conta inteira em cada
 * unidade, porque o preço tem de aguentar a encomenda de um só artigo.
 * Taxas de pagamento e comissão de agência não existem ao produto: repartem-se
 * pela faturação.
 */
import { EU_CUSTOMS_FEE_EFFECTIVE_FROM } from "@/lib/eu-category-fees-types";
import { isEuShippingCountry, type EuCustomsFeeOrderScope } from "@/lib/eu-customs-countries";
import { shouldRevertUnshippedProductCogs } from "@/lib/order-fulfillment-status";

export type BerAnalysisLineInput = {
  /** Chave de agrupamento (productId ou título). */
  key: string;
  title: string;
  units: number;
  /** Unidades desta linha sem custo de produto conhecido. */
  unitsMissingCost?: number;
  /** Faturação efetiva (preço pago, já com descontos), moeda base. */
  paidRevenue: number;
  /** Preço de hoje na loja × unidades, moeda base. */
  currentListRevenue: number;
  /** Custo de produto (fornecedor) das unidades, moeda base. */
  productCost: number;
  /** Taxa UE atribuída, moeda base. */
  euFee: number;
  /** Taxas de pagamento atribuídas, moeda base. */
  paymentFees: number;
};

/** Valores sem linha de produto: encomendas devolvidas por inteiro e a proteção de envio. */
export type BerUnassigned = {
  orders: number;
  /** Parte da faturação que é proteção de envio. */
  protection: number;
  revenue: number;
  productCost: number;
  euFee: number;
  paymentFees: number;
};

export type BerAnalysisInput = {
  lines: BerAnalysisLineInput[];
  unassigned?: BerUnassigned;
  orders: number;
  /** Gasto em anúncios sem comissão, moeda base (null = sem registo). */
  adSpend: number | null;
  /** Comissão de agência, moeda base. */
  agencyFee: number;
  /** Comissão ÷ gasto a usar enquanto o período não tem gasto (ex.: 0,1). */
  usualAgencyRate?: number;
  /** Taxa UE inteira por unidade, para o BER da regra de preço, moeda base. */
  priceEuFee: number;
};

type Block = {
  price: number;
  fees: number;
  margin: number;
  marginPct: number | null;
  ber: number | null;
};

export type BerAnalysisRow = {
  key: string;
  title: string;
  units: number;
  /** > 0: falta o custo destas unidades, por isso o BER verdadeiro é mais alto. */
  unitsMissingCost: number;
  unitCost: number;
  unitEuFee: number;
  /** Preço de hoje, sem taxas de pagamento e com a taxa UE inteira em cada unidade. */
  productUe: { price: number; margin: number; ber: number | null };
  /** Preço pago pelo cliente. */
  real: Block;
  /** Preço de hoje na loja. */
  listed: Block;
  realWithAgency: { agencyFee: number; margin: number; marginPct: number | null; ber: number | null };
  /** ROAS a partir do qual o produto dá lucro: BER real × (1 + comissão ÷ gasto). */
  roasBreakEven: number | null;
};

export type BerAnalysisTotals = {
  orders: number;
  units: number;
  unitsMissingCost: number;
  revenue: number;
  productCost: number;
  euFees: number;
  /** Taxa UE inteira por unidade, usada só no BER «Produto + UE». */
  priceEuFee: number;
  paymentFees: number;
  /** Faturação − custo − taxa UE − taxas pagamento. */
  grossMargin: number;
  grossMarginPct: number | null;
  currentListRevenue: number;
  productUeMargin: number;
  berProductUe: number | null;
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
  /** Faturação ÷ gasto em anúncios (sem comissão). */
  roas: number | null;
  /** ROAS mínimo para lucro: BER real × (1 + comissão ÷ gasto). */
  roasBreakEven: number | null;
  /** Margem bruta − anúncios − comissão. */
  result: number;
  /** Encomendas devolvidas por inteiro: contam nos totais, não têm linha. */
  unassignedOrders: number;
  /** Proteção de envio vendida: conta nos totais, não tem linha. */
  protectionRevenue: number;
};

export type BerAnalysis = {
  rows: BerAnalysisRow[];
  totals: BerAnalysisTotals;
};

/** A encomenda paga a taxa UE? Mesma regra do dashboard, vista encomenda a encomenda. */
export function orderPaysEuFee(
  order: {
    shippingCountryCode?: string | null;
    fulfillmentStatus?: string | null;
    financialStatus?: string | null;
    cancelledAt?: Date | string | null;
  },
  dayKey: string,
  scope: EuCustomsFeeOrderScope,
): boolean {
  if (scope === "none" || dayKey < EU_CUSTOMS_FEE_EFFECTIVE_FROM) return false;
  if (shouldRevertUnshippedProductCogs(order)) return false;
  return scope === "all_paid_orders" || isEuShippingCountry(order.shippingCountryCode);
}

function ber(price: number, margin: number): number | null {
  if (price <= 0 || margin <= 0) return null;
  return price / margin;
}

function pct(part: number, total: number): number | null {
  return total > 0 ? (part / total) * 100 : null;
}

export function computeBerAnalysis(input: BerAnalysisInput): BerAnalysis {
  const merged = new Map<string, Required<BerAnalysisLineInput>>();
  for (const l of input.lines) {
    if (l.units <= 0) continue;
    const missing = l.unitsMissingCost ?? 0;
    const prev = merged.get(l.key);
    if (!prev) {
      merged.set(l.key, { ...l, unitsMissingCost: missing });
      continue;
    }
    prev.units += l.units;
    prev.unitsMissingCost += missing;
    prev.paidRevenue += l.paidRevenue;
    prev.currentListRevenue += l.currentListRevenue;
    prev.productCost += l.productCost;
    prev.euFee += l.euFee;
    prev.paymentFees += l.paymentFees;
  }

  const products = [...merged.values()];
  const sum = (f: (p: Required<BerAnalysisLineInput>) => number) =>
    products.reduce((s, p) => s + f(p), 0);
  const extra = input.unassigned ?? { orders: 0, protection: 0, revenue: 0, productCost: 0, euFee: 0, paymentFees: 0 };

  const soldRevenue = sum((p) => p.paidRevenue);
  const agencyFee = Math.max(0, input.agencyFee);
  const adSpend = input.adSpend;
  const agencyRate = adSpend != null && adSpend > 0 ? agencyFee / adSpend : (input.usualAgencyRate ?? 0);

  const rows: BerAnalysisRow[] = products.map((p) => {
    const u = p.units;
    const unitCost = p.productCost / u;
    const unitEuFee = p.euFee / u;
    const paid = p.paidRevenue / u;
    const listed = p.currentListRevenue / u;
    const feeRate = p.paidRevenue > 0 ? p.paymentFees / p.paidRevenue : 0;

    const realFees = p.paymentFees / u;
    const realMargin = paid - unitCost - unitEuFee - realFees;
    const productUeMargin = listed - unitCost - input.priceEuFee;
    const listedFees = listed * feeRate;
    const listedMargin = listed - unitCost - unitEuFee - listedFees;
    const unitAgency = soldRevenue > 0 ? (agencyFee * (p.paidRevenue / soldRevenue)) / u : 0;
    const agencyMargin = realMargin - unitAgency;

    // Sem nenhum custo conhecido não há BER: seria um número bom demais e falso.
    const known = p.unitsMissingCost < u;
    const berOf = (price: number, margin: number) => (known ? ber(price, margin) : null);
    const berReal = berOf(paid, realMargin);

    return {
      key: p.key,
      title: p.title,
      units: u,
      unitsMissingCost: p.unitsMissingCost,
      unitCost,
      unitEuFee,
      productUe: { price: listed, margin: productUeMargin, ber: berOf(listed, productUeMargin) },
      real: { price: paid, fees: realFees, margin: realMargin, marginPct: pct(realMargin, paid), ber: berReal },
      listed: {
        price: listed,
        fees: listedFees,
        margin: listedMargin,
        marginPct: pct(listedMargin, listed),
        ber: berOf(listed, listedMargin),
      },
      realWithAgency: {
        agencyFee: unitAgency,
        margin: agencyMargin,
        marginPct: pct(agencyMargin, paid),
        ber: berOf(paid, agencyMargin),
      },
      roasBreakEven: berReal != null ? berReal * (1 + agencyRate) : null,
    };
  });

  rows.sort((a, b) => b.units - a.units || b.real.price * b.units - a.real.price * a.units);

  const revenue = soldRevenue + extra.revenue;
  const soldCost = sum((p) => p.productCost);
  const soldEuFees = sum((p) => p.euFee);
  const productCost = soldCost + extra.productCost;
  const euFees = soldEuFees + extra.euFee;
  const paymentFees = sum((p) => p.paymentFees) + extra.paymentFees;
  const grossMargin = revenue - productCost - euFees - paymentFees;
  const currentListRevenue = sum((p) => p.currentListRevenue);
  // Os blocos ao preço de hoje falam só dos artigos vendidos.
  const units = sum((p) => p.units);
  const productUeMargin = currentListRevenue - soldCost - input.priceEuFee * units;
  const listedFees = rows.reduce((s, r) => s + r.listed.fees * r.units, 0);
  const listedMargin = currentListRevenue - soldCost - soldEuFees - listedFees;
  const realWithAgencyMargin = grossMargin - agencyFee;
  const berReal = ber(revenue, grossMargin);

  return {
    rows,
    totals: {
      orders: input.orders,
      units,
      unitsMissingCost: sum((p) => p.unitsMissingCost),
      revenue,
      productCost,
      euFees,
      priceEuFee: input.priceEuFee,
      paymentFees,
      grossMargin,
      grossMarginPct: pct(grossMargin, revenue),
      currentListRevenue,
      productUeMargin,
      berProductUe: ber(currentListRevenue, productUeMargin),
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
      roas: adSpend != null && adSpend > 0 ? revenue / adSpend : null,
      roasBreakEven: berReal != null ? berReal * (1 + agencyRate) : null,
      result: grossMargin - (adSpend ?? 0) - agencyFee,
      unassignedOrders: extra.orders,
      protectionRevenue: extra.protection,
    },
  };
}
