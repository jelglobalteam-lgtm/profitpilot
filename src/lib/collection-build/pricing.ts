/**
 * Preços dos produtos copiados para outra loja.
 * Regra da operação: os preços terminam sempre em x4,95 ou x9,95,
 * também depois da conversão de moeda.
 */

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** x4,95 ou x9,95 mais próximo (mínimo 4,95). */
export function roundToPriceEnding(value: number): number {
  const steps = Math.max(1, Math.round((value + 0.05) / 5));
  return round2(steps * 5 - 0.05);
}

export type PricePair = { price: number; compareAt: number | null };

/**
 * Converte preço e preço de comparação com a taxa dada.
 * Com taxa 1 (mesma moeda) devolve os valores originais sem mexer.
 */
export function convertPrice(input: PricePair, rate: number): PricePair {
  if (rate === 1) return { price: input.price, compareAt: input.compareAt };
  const price = roundToPriceEnding(input.price * rate);
  if (input.compareAt == null) return { price, compareAt: null };
  let compareAt = roundToPriceEnding(input.compareAt * rate);
  if (compareAt <= price) compareAt = input.compareAt > input.price ? round2(price + 5) : 0;
  return { price, compareAt: compareAt > price ? compareAt : null };
}

/**
 * Preço da casa: converte, termina em x4,95/x9,95 e recalcula o preço de
 * comparação para manter a mesma percentagem de desconto da origem.
 * Com taxa 1 e um preço já terminado em x4,95/x9,95 fica igual.
 */
export function housePrice(price: number, compareAt: number | null, rate: number): PricePair {
  const p = roundToPriceEnding(price * rate);
  if (compareAt == null || !(compareAt > price) || price <= 0) return { price: p, compareAt: null };
  const discount = 1 - price / compareAt;
  const c = roundToPriceEnding(p / (1 - discount));
  return { price: p, compareAt: c > p ? c : null };
}

/** Câmbios fixos da operação (ex.: a Marlow vende em libras a 0,85). */
export const FIXED_RATES: Record<string, number> = { "EUR>GBP": 0.85 };
