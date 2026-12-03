/**
 * Ordem final de uma coleção montada a partir de links de concorrentes.
 *
 * Regra: os produtos individuais (links /products/...) ficam à frente, pela
 * ordem em que os links foram colados; a seguir vem cada coleção de origem
 * inteira, também pela ordem dos links, respeitando a ordem do concorrente.
 * Só entram produtos de origem que já têm correspondência na loja.
 */

export type SourceProduct = {
  /** `${domínio}:${id}` — único entre todas as origens. */
  key: string;
  handle: string;
  title: string;
  imageUrl: string;
  price: number;
};

export type SourceLink = {
  kind: "collection" | "product";
  products: SourceProduct[];
};

export type FinalOrder = {
  /** IDs dos produtos da loja, pela ordem final. */
  order: string[];
  /** Produtos de origem ainda sem correspondência (por importar). */
  unmatched: string[];
};

export function buildFinalOrder(
  links: SourceLink[],
  matches: ReadonlyMap<string, string>,
): FinalOrder {
  const order: string[] = [];
  const unmatched: string[] = [];
  const seen = new Set<string>();

  const visit = (link: SourceLink) => {
    for (const sp of link.products) {
      const own = matches.get(sp.key);
      if (!own) {
        if (!unmatched.includes(sp.key)) unmatched.push(sp.key);
        continue;
      }
      if (seen.has(own)) continue;
      seen.add(own);
      order.push(own);
    }
  };

  links.filter((l) => l.kind === "product").forEach(visit);
  links.filter((l) => l.kind === "collection").forEach(visit);
  return { order, unmatched };
}

/**
 * Regra de importação: os 3 primeiros produtos devem ser os 3 mais baratos.
 * Só avisa (não reordena). Devolve as posições (base 1) dos produtos que
 * estão entre os 3 mais baratos mas fora do topo, ou null se está tudo bem.
 */
export function cheapestFirstWarning(
  prices: number[],
): { misplacedPositions: number[] } | null {
  if (prices.length < 4) return null;
  const threshold = [...prices].sort((a, b) => a - b)[2];
  const topOk = prices.slice(0, 3).every((v) => v <= threshold);
  if (topOk) return null;
  const misplacedPositions = prices
    .map((v, i) => ({ v, pos: i + 1 }))
    .filter(({ v, pos }) => pos > 3 && v < threshold)
    .map(({ pos }) => pos);
  return { misplacedPositions };
}
