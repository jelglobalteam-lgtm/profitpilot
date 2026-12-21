/** Um registo do histórico de COGS (cogshistories): custo de uma variante a partir de uma data. */
export type CostPoint = { cost: number; from: Date; variantId?: string | null };

/** Mudança de preço de uma variante. */
export type CostChange = { from: number; to: number; at: Date };

export type ProductCostHistory = {
  /** Custo mais antigo registado (qualquer variante). */
  original: number | null;
  /** Custo atual: o da última mudança, ou o do registo mais recente se nunca mudou. */
  current: number | null;
  /** Data do registo mais recente de qualquer variante. */
  currentAt: Date | null;
  /** Mudança mais recente de uma mesma variante (null se nenhuma variante mudou de preço). */
  lastChange: CostChange | null;
  /** Custo atual de cada variante (tamanhos e cores podem ter preços diferentes). */
  variantCosts: number[];
};

const EPS = 0.004;

/**
 * Histórico do COGS de um produto, visto variante a variante.
 * Tamanhos com preços diferentes (ex.: 21,75 € e 22,22 €) não são uma mudança de preço: só conta quando
 * a mesma variante passa de um custo a outro.
 */
export function productCostHistory(points: CostPoint[]): ProductCostHistory {
  if (points.length === 0) return { original: null, current: null, currentAt: null, lastChange: null, variantCosts: [] };
  const sorted = [...points].sort((a, b) => a.from.getTime() - b.from.getTime());
  const byVariant = new Map<string, CostPoint[]>();
  for (const p of sorted) {
    const k = p.variantId || "_";
    byVariant.set(k, [...(byVariant.get(k) ?? []), p]);
  }
  let lastChange: CostChange | null = null;
  const variantCosts: number[] = [];
  for (const list of byVariant.values()) {
    for (let i = 1; i < list.length; i++) {
      const prev = list[i - 1];
      const cur = list[i];
      if (Math.abs(prev.cost - cur.cost) <= EPS) continue;
      if (!lastChange || cur.from.getTime() >= lastChange.at.getTime()) lastChange = { from: prev.cost, to: cur.cost, at: cur.from };
    }
    variantCosts.push(list[list.length - 1].cost);
  }
  const latest = sorted[sorted.length - 1];
  return {
    original: sorted[0].cost,
    current: lastChange ? lastChange.to : latest.cost,
    currentAt: latest.from,
    lastChange,
    variantCosts,
  };
}

/**
 * Preço visto na PrimeFlow ou numa fatura que não bate com o COGS registado.
 * Não conta se for igual ao custo de alguma variante, nem se for mais antigo do que a última mudança registada
 * (o COGS foi atualizado depois e a observação ficou ultrapassada).
 */
export function observedDiffers(
  obs: { price: number; at: Date } | null,
  hist: ProductCostHistory,
  fallbackCurrent: number | null,
): boolean {
  if (!obs) return false;
  const costs = hist.variantCosts.length ? hist.variantCosts : fallbackCurrent != null ? [fallbackCurrent] : [];
  if (costs.length === 0) return false;
  if (costs.some((c) => Math.abs(c - obs.price) <= EPS)) return false;
  if (hist.lastChange && obs.at.getTime() < hist.lastChange.at.getTime()) return false;
  return true;
}
