import { hammingHex } from "@/lib/collection-build/image-hash";
import type { SourceProduct } from "@/lib/collection-build/ordering";

/**
 * Liga cada produto de origem (concorrente) ao produto importado na loja.
 * Por ordem de força: etiqueta Source-<id> (só se for única), handle igual,
 * título igual e, por fim, imagem principal mais parecida (dHash).
 * Cada produto da loja só é usado uma vez.
 */

export type MatchSource = SourceProduct & {
  sourceId: string;
  imageHash: string | null;
};

export type MatchCandidate = {
  id: string;
  handle: string;
  title: string;
  tags: string[];
  imageHash: string | null;
  price: number;
};

export type MatchMethod = "source_tag" | "handle" | "title" | "image" | "jel";

export type Match = { productId: string; method: MatchMethod };

/** Distância máxima (em 64 bits) para considerar a mesma imagem. */
export const MAX_IMAGE_DISTANCE = 10;

function normTitle(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

export function matchSourceProducts(
  sources: MatchSource[],
  candidates: MatchCandidate[],
): Map<string, Match> {
  const out = new Map<string, Match>();
  const used = new Set<string>();

  const take = (s: MatchSource, c: MatchCandidate, method: MatchMethod) => {
    out.set(s.key, { productId: c.id, method });
    used.add(c.id);
  };

  const uniqueFree = (pred: (c: MatchCandidate) => boolean) => {
    const hits = candidates.filter(pred);
    return hits.length === 1 && !used.has(hits[0].id) ? hits[0] : null;
  };

  const passes: Array<[MatchMethod, (s: MatchSource) => (c: MatchCandidate) => boolean]> = [
    [
      "source_tag",
      (s) => (c) => c.tags.some((t) => t.toLowerCase() === `source-${s.sourceId}`.toLowerCase()),
    ],
    ["handle", (s) => (c) => c.handle === s.handle],
    ["title", (s) => (c) => normTitle(c.title) === normTitle(s.title)],
  ];

  for (const [method, predFor] of passes) {
    for (const s of sources) {
      if (out.has(s.key)) continue;
      const hit = uniqueFree(predFor(s));
      if (hit) take(s, hit, method);
    }
  }

  const pairs: Array<{ s: MatchSource; c: MatchCandidate; d: number }> = [];
  for (const s of sources) {
    if (out.has(s.key) || !s.imageHash) continue;
    for (const c of candidates) {
      if (used.has(c.id) || !c.imageHash) continue;
      const d = hammingHex(s.imageHash, c.imageHash);
      if (d <= MAX_IMAGE_DISTANCE) pairs.push({ s, c, d });
    }
  }
  pairs.sort((a, b) => a.d - b.d);
  for (const { s, c } of pairs) {
    if (out.has(s.key) || used.has(c.id)) continue;
    take(s, c, "image");
  }
  return out;
}
