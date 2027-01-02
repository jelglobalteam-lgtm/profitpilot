/** Regras dos criativos usadas no ecrã e no servidor (sem acesso a dados). */

/** Mais de 1% de diferença entre largura e altura. */
export function isNotSquare(a: { width: number; height: number }): boolean {
  return a.width > 0 && a.height > 0 && Math.abs(a.width - a.height) / Math.max(a.width, a.height) > 0.01;
}

/** Há imagens carregadas por avaliar: nem escolhidas nem descartadas, sem OK e ainda por publicar. */
export function needsReview(b: { candidates: number; creativesOk: boolean; published: boolean }): boolean {
  return b.candidates > 0 && !b.creativesOk && !b.published;
}

/** As pastas publicadas ficam no fim; dentro de cada grupo mantém-se a ordem recebida. */
export function publishedLast<T>(rows: T[], isPublished: (row: T) => boolean): T[] {
  return [...rows.filter((r) => !isPublished(r)), ...rows.filter(isPublished)];
}

/** Muda quando o ficheiro é substituído, para o navegador não mostrar a imagem antiga guardada. */
export function fileVersion(fileId: string): string {
  return /(\d+)(?:\?.*)?$/.exec(fileId)?.[1] ?? "";
}

/** Imagem pequena pedida diretamente à Shopify, que a entrega logo. As de outros sítios ficam como estão. */
export function sizedImage(url: string, width: number): string {
  try {
    const u = new URL(url);
    if (u.hostname !== "cdn.shopify.com" && !u.pathname.startsWith("/cdn/shop/")) return url;
    u.searchParams.set("width", String(width));
    return u.toString();
  } catch {
    return url;
  }
}

/** Para mostrar, a imagem vem da Shopify. Sem largura (descarregar, zip) ou ainda por processar, passa pela app. */
export function assetSrc(a: { id: string; version: string; url?: string }, width?: number): string {
  if (width && a.url) {
    const direct = sizedImage(a.url, width);
    if (direct !== a.url) return direct;
  }
  const q = new URLSearchParams();
  if (width) q.set("w", String(width));
  if (a.version) q.set("v", a.version);
  const s = q.toString();
  return `/api/collection-builds/assets/${a.id}${s ? `?${s}` : ""}`;
}

/** Liga a tarefa automática à sua pasta. */
export const reviewTaskRef = (buildId: string) => `montagem|${buildId}`;
