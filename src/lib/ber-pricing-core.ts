import { FIXED_RATES } from "@/lib/collection-build/pricing";

/**
 * Regra de preço (cálculo puro): BER até um máximo, margem mínima em euros, ou as duas.
 *
 * BER = preço ÷ (preço − custo − taxa UE). É o mesmo «BER só produto + UE» da Análise BER,
 * com a taxa UE inteira em cada unidade: o preço tem de aguentar a encomenda de um só artigo.
 * Só o ROAS mínimo usa a taxa repartida pelos artigos do pacote, que é a que foi mesmo cobrada.
 */

export const DEFAULT_TARGET_BER = 1.7;
/** Os BER que estão sempre à escolha em cada produto. */
export const QUICK_BERS = [1.6, 1.7];
export const DEFAULT_MIN_MARGIN_EUR = 35;
/** Os 3 primeiros produtos de cada coleção ficam mais baratos de propósito. */
export const TOP3_MAX_BER = 1.85;
/** Proteção contra enganos a escrever: um preço novo não pode passar o triplo nem descer do terço. */
export const MAX_PRICE_JUMP = 3;

export type PriceRuleMode = "ber" | "margem" | "ambas";
export type PriceRule = { mode: PriceRuleMode; ber: number; marginEur: number };
export type VariantPrice = { id: string; price: number; compareAt: number | null };
/** Um preço e um custo que existem no produto (as variantes iguais juntam-se). */
export type PricePoint = { price: number; compareAt: number | null; cost: number | null };
/** Taxas de pagamento ÷ faturação e comissão ÷ anúncios da loja, para o ROAS mínimo. */
/** `euFee`: taxa UE cobrada em média por artigo. Sem ela, conta inteira. */
export type StoreRates = { feeRate: number; agencyRate: number; euFee?: number };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function isValidRule(rule: PriceRule): boolean {
  const okBer = Number.isFinite(rule.ber) && rule.ber > 1 && rule.ber <= 10;
  const okMargin = Number.isFinite(rule.marginEur) && rule.marginEur >= 0 && rule.marginEur <= 500;
  return rule.mode === "ber" ? okBer : rule.mode === "margem" ? okMargin : okBer && okMargin;
}

/** Converte euros para a moeda da loja com o câmbio fixo da operação. */
export function eurToStore(valueEur: number, currency: string): number {
  const cur = currency.toUpperCase();
  return cur === "EUR" ? valueEur : round2(valueEur * (FIXED_RATES[`EUR>${cur}`] ?? 1));
}

/** Próximo x4,95 ou x9,95 igual ou acima do valor. */
export function ceilToPriceEnding(value: number): number {
  const steps = Math.max(1, Math.ceil((value + 0.05) / 5 - 1e-6));
  return round2(steps * 5 - 0.05);
}

/** Preço exato a partir do qual a regra se cumpre, antes de acertar o final. */
export function minPriceForRule(cost: number, euFee: number, rule: PriceRule, currency: string): number {
  const total = cost + euFee;
  const byBer = (total * rule.ber) / (rule.ber - 1);
  const byMargin = total + eurToStore(rule.marginEur, currency);
  return rule.mode === "ber" ? byBer : rule.mode === "margem" ? byMargin : Math.max(byBer, byMargin);
}

/** ROAS a partir do qual os anúncios dão lucro a este preço, com taxas de pagamento e agência. */
export function breakEvenRoas(price: number, cost: number, euFee: number, rates: StoreRates): number | null {
  const left = price - cost - euFee - price * rates.feeRate;
  return price > 0 && left > 0 ? (price / left) * (1 + rates.agencyRate) : null;
}

export type PriceCheck = {
  /** Pior caso entre as variantes. null = o preço não cobre o custo. */
  ber: number | null;
  margin: number;
  roas: number | null;
  okBer: boolean;
  okMargin: boolean;
  /** Cumpre a regra escolhida. */
  ok: boolean;
  /** Para a lista a rever: o próprio limite também entra. */
  highBer: boolean;
  lowMargin: boolean;
};

/** Avalia o produto pela variante em pior situação. Sem nenhum custo conhecido não há resultado. */
export function checkPoints(
  points: PricePoint[],
  euFee: number,
  rule: PriceRule,
  currency: string,
  rates: StoreRates | null,
): PriceCheck | null {
  const known = points.filter((p): p is PricePoint & { cost: number } => (p.cost ?? 0) > 0);
  if (!known.length) return null;
  const bers = known.map((p) => {
    const m = p.price - p.cost - euFee;
    return p.price > 0 && m > 0 ? p.price / m : null;
  });
  const ber = bers.some((b) => b == null) ? null : Math.max(...(bers as number[]));
  const margin = round2(Math.min(...known.map((p) => p.price - p.cost - euFee)));
  const roases = rates ? known.map((p) => breakEvenRoas(p.price, p.cost, rates.euFee ?? euFee, rates)) : [null];
  // Compara-se com o número que se vê no ecrã, a duas casas.
  const okBer = ber != null && round2(ber) <= rule.ber;
  const minMargin = eurToStore(rule.marginEur, currency);
  const okMargin = margin >= minMargin;
  return {
    ber,
    margin,
    roas: roases.some((r) => r == null) ? null : Math.max(...(roases as number[])),
    okBer,
    okMargin,
    ok: rule.mode === "ber" ? okBer : rule.mode === "margem" ? okMargin : okBer && okMargin,
    highBer: ber == null || round2(ber) >= rule.ber,
    lowMargin: margin <= minMargin,
  };
}

/** Preço mais baixo, terminado em x4,95/x9,95, com que todas as variantes cumprem a regra. */
export function priceByRule(points: PricePoint[], euFee: number, rule: PriceRule, currency: string): number | null {
  const known = points.filter((p): p is PricePoint & { cost: number } => (p.cost ?? 0) > 0);
  if (!known.length || !isValidRule(rule)) return null;
  const base = Math.min(...points.map((p) => p.price));
  const target = ceilToPriceEnding(
    Math.max(...known.map((p) => minPriceForRule(p.cost, euFee, rule, currency) - (p.price - base))),
  );
  // A regra avalia-se a duas casas: o degrau abaixo pode já cumprir.
  const below = round2(target - 5);
  return below > 0 && checkPoints(reprice(points, below), euFee, rule, currency, null)?.ok ? below : target;
}

/** Com que se mede um preço novo: os valores da casa, ou os escritos em cima quando são mais exigentes. */
export function priceGoal(rule: PriceRule): PriceRule {
  return { mode: "ambas", ber: Math.min(rule.ber, DEFAULT_TARGET_BER), marginEur: Math.max(rule.marginEur, DEFAULT_MIN_MARGIN_EUR) };
}

/** `ok`: o preço de hoje já lá chega, por isso não se sugere outro mais baixo. */
export type PriceOption = { label: string; price: number; ok: boolean };

/** Os botões de preço novo: BER 1,6, BER 1,7 e margem de 35 €, mais os valores escritos em cima que sejam mais exigentes. */
export function priceChoices(rule: PriceRule): { label: string; rule: PriceRule }[] {
  const goal = priceGoal(rule);
  const text = (n: number) => String(n).replace(".", ",");
  const bers = [...new Set([...QUICK_BERS, goal.ber])].sort((a, b) => a - b);
  const margins = [...new Set([DEFAULT_MIN_MARGIN_EUR, goal.marginEur])];
  return [
    ...bers.map((ber) => ({ label: `BER ${text(ber)}`, rule: { ...goal, mode: "ber" as const, ber } })),
    ...margins.map((marginEur) => ({ label: `Margem ${text(marginEur)} €`, rule: { ...goal, mode: "margem" as const, marginEur } })),
  ];
}

/** O preço de cada botão neste produto. */
export function priceOptions(points: PricePoint[], euFee: number, rule: PriceRule, currency: string): PriceOption[] {
  return priceChoices(rule).flatMap((c) => {
    const price = priceByRule(points, euFee, c.rule, currency);
    return price != null ? [{ label: c.label, price, ok: checkPoints(points, euFee, c.rule, currency, null)?.ok ?? false }] : [];
  });
}

/** Preços novos. As variantes mais caras mantêm a diferença para a mais barata; o preço de comparação não muda. */
export function reprice<T extends { price: number }>(items: T[], newPrice: number): T[] {
  if (!items.length) return [];
  const min = Math.min(...items.map((v) => v.price));
  return items.map((v) => ({ ...v, price: round2(newPrice + (v.price - min)) }));
}

/** Motivo para recusar um preço, ou null se pode ser aplicado. */
export function refusePrice(points: PricePoint[], newPrice: number, euFee: number): string | null {
  const from = Math.min(...points.map((p) => p.price));
  if (from > 0 && (newPrice > from * MAX_PRICE_JUMP || newPrice < from / MAX_PRICE_JUMP)) {
    return "A diferença para o preço atual é demasiado grande. Confirme se não há engano.";
  }
  const next = reprice(points, newPrice);
  if (next.some((p) => p.compareAt != null && p.price >= p.compareAt)) {
    return "O preço novo fica igual ou acima do preço riscado. Mude primeiro o preço riscado na Shopify.";
  }
  if (next.some((p) => (p.cost ?? 0) > 0 && p.price - (p.cost ?? 0) - euFee <= 0)) {
    return "O preço não cobre o custo e a taxa da UE.";
  }
  return null;
}
