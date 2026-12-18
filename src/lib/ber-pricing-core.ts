import { FIXED_RATES, roundToPriceEnding } from "@/lib/collection-build/pricing";

/**
 * Regras de preço por BER (cálculo puro).
 *
 * BER = preço ÷ (preço − COG − taxa UE). O COG é o da Shopify e a taxa UE conta
 * inteira em cada produto (5 €), porque o preço tem de aguentar a encomenda de
 * um só artigo. Na loja do Reino Unido não há taxa UE.
 */

export const DEFAULT_TARGET_BER = 1.7;
export const DEFAULT_MIN_MARGIN_EUR = 35;
/** Tolerância dos 3 produtos mais baratos no topo de uma coleção. */
export const TOP3_MAX_BER = 1.85;

export type PriceRuleMode = "ber" | "margem" | "ambas";
export type PriceRule = { mode: PriceRuleMode; ber: number; marginEur: number };

const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

export function unitMargin(price: number, cost: number, euFee: number): number {
  return round2(price - cost - euFee);
}

export function unitBer(price: number, cost: number, euFee: number): number | null {
  const margin = price - cost - euFee;
  if (price <= 0 || margin <= 0) return null;
  return price / margin;
}

/** Converte um valor em euros para a moeda da loja com o câmbio fixo da operação. */
export function eurToStore(valueEur: number, currency: string): number {
  const cur = currency.toUpperCase();
  if (cur === "EUR") return valueEur;
  return round2(valueEur * (FIXED_RATES[`EUR>${cur}`] ?? 1));
}

/** Próximo x4,95 ou x9,95 igual ou acima do valor. */
export function ceilToPriceEnding(value: number): number {
  const steps = Math.max(1, Math.ceil(round2(value + 0.05) / 5 - 1e-9));
  return round2(steps * 5 - 0.05);
}

export type PriceCheck = {
  ber: number | null;
  margin: number;
  okBer: boolean;
  okMargin: boolean;
  /** Cumpre a regra escolhida. */
  ok: boolean;
};

/** Meio passo de preço: um BER de 1,72 a 59,95 é o mais perto de 1,70 que se consegue. */
export const BER_TOLERANCE = 0.05;

export function checkPrice(
  price: number,
  cost: number,
  euFee: number,
  rule: PriceRule,
  currency: string,
): PriceCheck {
  const ber = unitBer(price, cost, euFee);
  const margin = unitMargin(price, cost, euFee);
  const okBer = ber != null && ber <= rule.ber + BER_TOLERANCE;
  const okMargin = margin >= eurToStore(rule.marginEur, currency) - 0.005;
  const ok = rule.mode === "ber" ? okBer : rule.mode === "margem" ? okMargin : okBer && okMargin;
  return { ber, margin, okBer, okMargin, ok };
}

/** Preço terminado em x4,95/x9,95 que cumpre a regra. Sem custo não há sugestão. */
export function suggestPrice(
  cost: number,
  euFee: number,
  rule: PriceRule,
  currency: string,
): number | null {
  if (!(cost > 0) || !(rule.ber > 1)) return null;
  const base = cost + euFee;
  const byBer = roundToPriceEnding((base * rule.ber) / (rule.ber - 1));
  const byMargin = ceilToPriceEnding(base + eurToStore(rule.marginEur, currency));
  if (rule.mode === "ber") return byBer;
  if (rule.mode === "margem") return byMargin;
  return Math.max(byBer, byMargin);
}

/** Preço de comparação que mantém a percentagem de desconto atual. */
export function scaleCompareAt(
  oldPrice: number,
  oldCompareAt: number | null,
  newPrice: number,
): number | null {
  if (oldCompareAt == null || oldPrice <= 0 || oldCompareAt <= oldPrice) return null;
  const next = roundToPriceEnding((newPrice * oldCompareAt) / oldPrice);
  return next > newPrice ? next : round2(next + 5);
}

export type VariantPrice = { id: string; price: number; compareAt: number | null };

/**
 * Novo preço por variante. Se todas tiverem o mesmo preço, ficam com o novo; se
 * houver preços diferentes (tamanhos, modelos), mantém-se a diferença em euros.
 */
export function repriceVariants(variants: VariantPrice[], newPrice: number): VariantPrice[] {
  if (!variants.length) return [];
  const min = Math.min(...variants.map((v) => v.price));
  return variants.map((v) => {
    const price = v.price === min ? round2(newPrice) : roundToPriceEnding(newPrice + (v.price - min));
    return { id: v.id, price, compareAt: scaleCompareAt(v.price, v.compareAt, price) };
  });
}
