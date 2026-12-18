import { jelCodeFromTags } from "@/lib/collection-build/jel-codes";

/**
 * Liga o mesmo produto entre lojas (função pura).
 *
 * O nome muda por mercado e o código JEL só existe nas quatro lojas nos produtos
 * mais recentes. O nome do ficheiro das imagens mantém-se na cópia entre lojas
 * (a Shopify pode juntar-lhe um identificador no fim ou mudar a extensão).
 */

export type ProductIndexEntry = {
  storeId: string;
  productId: string;
  title: string;
  jel: string | null;
  imageKeys: string[];
  variants: number;
  sku: string | null;
  imageUrl: string | null;
};

export type LinkMethod = "jel" | "imagem" | "nome" | "sku";
export type ProductLink = { entry: ProductIndexEntry; method: LinkMethod; score: number };

const UUID_SUFFIX = /_[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Nomes como "1", "image-1" ou "C056" repetem-se em produtos diferentes. */
const MIN_KEY = 12;

export function imageKeysFromUrl(url: string): string[] {
  const file = decodeURIComponent(url.split("?")[0].split("/").pop() ?? "").replace(/\.[a-z0-9]{2,5}$/i, "");
  const full = file.toLowerCase();
  if (!full) return [];
  const base = full.replace(UUID_SUFFIX, "");
  return [...new Set([full, base])].filter((k) => k.length >= MIN_KEY);
}

export function indexEntry(
  storeId: string,
  p: {
    id: string;
    title: string;
    tags: string[];
    imageUrls: string[];
    variants: number;
    sku: string | null;
  },
): ProductIndexEntry {
  return {
    storeId,
    productId: p.id,
    title: p.title.trim(),
    jel: jelCodeFromTags(p.tags),
    imageKeys: [...new Set(p.imageUrls.flatMap(imageKeysFromUrl))],
    variants: p.variants,
    sku: p.sku?.trim() || null,
    imageUrl: p.imageUrls[0] ?? null,
  };
}

const norm = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, " ").trim();

function score(a: ProductIndexEntry, b: ProductIndexEntry): { score: number; method: LinkMethod } | null {
  if (a.jel && b.jel) return a.jel === b.jel ? { score: 100, method: "jel" } : null;
  const shared = a.imageKeys.filter((k) => b.imageKeys.includes(k)).length;
  const sameTitle = norm(a.title) === norm(b.title) && norm(a.title).length > 8;
  const sameSku = Boolean(a.sku && b.sku && a.sku === b.sku && a.sku.length >= 5);
  if (!shared && !sameTitle && !sameSku) return null;
  const s = Math.min(shared, 3) * 10 + (sameTitle ? 12 : 0) + (sameSku ? 8 : 0) + (a.variants === b.variants ? 4 : 0);
  return { score: s, method: shared ? "imagem" : sameTitle ? "nome" : "sku" };
}

/** Pontuação mínima: uma imagem em comum, ou nome igual, ou SKU com o mesmo n.º de variantes. */
const MIN_SCORE = 10;

/**
 * O produto correspondente em cada uma das outras lojas. Em caso de empate entre
 * dois candidatos não escolhe nenhum: mais vale faltar do que mudar o preço do
 * produto errado.
 */
export function findLinks(
  source: ProductIndexEntry,
  candidates: ProductIndexEntry[],
): Map<string, ProductLink> {
  const best = new Map<string, ProductLink & { tie: boolean }>();
  for (const c of candidates) {
    if (c.storeId === source.storeId) continue;
    const s = score(source, c);
    if (!s || s.score < MIN_SCORE) continue;
    const cur = best.get(c.storeId);
    if (!cur || s.score > cur.score) best.set(c.storeId, { entry: c, ...s, tie: false });
    else if (s.score === cur.score) cur.tie = true;
  }
  return new Map(
    [...best].filter(([, l]) => !l.tie).map(([k, { entry, method, score: sc }]) => [k, { entry, method, score: sc }]),
  );
}
