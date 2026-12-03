import { signatureDistance } from "@/lib/collection-build/image-hash";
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

/** Distância máxima entre assinaturas para considerar o mesmo produto. */
export const MAX_IMAGE_DISTANCE = 0.28;
/** A melhor imagem tem de ganhar à segunda por esta folga (senão é ambíguo). */
export const MIN_IMAGE_MARGIN = 0.04;

function normTitle(t: string): string {
  return t
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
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

  // Imagem: só liga pares que são o melhor um do outro, abaixo do limiar e
  // com folga clara para a segunda hipótese (evita ligar produtos parecidos).
  const freeSources = sources.filter((s) => !out.has(s.key) && s.imageHash);
  const freeCands = candidates.filter((c) => !used.has(c.id) && c.imageHash);
  const dist = new Map<string, number>();
  for (const s of freeSources) {
    for (const c of freeCands) {
      const d = signatureDistance(s.imageHash, c.imageHash);
      if (d != null) dist.set(`${s.key}\u0000${c.id}`, d);
    }
  }
  const ranked = <T,>(items: T[], d: (x: T) => number | undefined) =>
    items
      .map((x) => ({ x, d: d(x) }))
      .filter((e): e is { x: T; d: number } => e.d != null)
      .sort((a, b) => a.d - b.d);
  for (const s of freeSources) {
    const forSource = ranked(freeCands, (c) => dist.get(`${s.key}\u0000${c.id}`));
    const best = forSource[0];
    if (!best || best.d > MAX_IMAGE_DISTANCE) continue;
    if (forSource[1] && forSource[1].d - best.d < MIN_IMAGE_MARGIN) continue;
    const forCand = ranked(freeSources, (x) => dist.get(`${x.key}\u0000${best.x.id}`));
    if (forCand[0]?.x.key !== s.key) continue;
    if (forCand[1] && forCand[1].d - best.d < MIN_IMAGE_MARGIN) continue;
    if (used.has(best.x.id)) continue;
    take(s, best.x, "image");
  }
  return out;
}
