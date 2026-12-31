import "server-only";

import sharp from "sharp";
import { contentBox, dHashBits, encodeSignature } from "@/lib/collection-build/image-hash";
import { localePrefix, type ParsedSourceLink } from "@/lib/collection-build/source-links";

/**
 * Leitura pública das lojas de origem (Shopify): /collections/x/products.json
 * devolve os produtos pela ordem da coleção; /products/x.json um produto.
 */

export type FetchedSourceProduct = {
  key: string;
  sourceId: string;
  handle: string;
  title: string;
  imageUrl: string;
  price: number;
  /** Prefixo de língua com que o produto se lê na loja de origem («/en»). */
  prefix: string;
};

type PublicProduct = {
  id: number | string;
  handle: string;
  title: string;
  images?: Array<{ src?: string }>;
  image?: { src?: string } | null;
  variants?: Array<{ price?: string | number }>;
};

const HEADERS = {
  "User-Agent":
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36",
  Accept: "application/json",
};

function toFetched(domain: string, p: PublicProduct, prefix: string): FetchedSourceProduct {
  const src = p.images?.[0]?.src ?? p.image?.src ?? "";
  return {
    key: `${domain}:${p.id}`,
    sourceId: String(p.id),
    handle: String(p.handle ?? ""),
    title: String(p.title ?? ""),
    imageUrl: src.startsWith("//") ? `https:${src}` : src,
    price: Number(p.variants?.[0]?.price ?? 0) || 0,
    prefix,
  };
}

class HttpError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
  }
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: HEADERS, cache: "no-store", redirect: "follow" });
  if (!res.ok) throw new HttpError(`${new URL(url).hostname} respondeu ${res.status}.`, res.status);
  return res.json();
}

/** Para onde a loja reencaminha a página (ex. /products/x → /en/products/x). */
async function redirectPrefix(domain: string, path: string): Promise<string> {
  try {
    const res = await fetch(`https://${domain}${path}`, {
      headers: { ...HEADERS, Accept: "text/html" },
      cache: "no-store",
      redirect: "follow",
    });
    return localePrefix(res.url);
  } catch {
    return "";
  }
}

/**
 * Lê com o prefixo dado; se der 404, tenta o prefixo para onde a loja
 * reencaminha e, por fim, «/en» (lojas com os produtos noutra língua por defeito).
 */
async function withPrefix<T>(
  domain: string,
  path: string,
  prefix: string,
  read: (prefix: string) => Promise<T>,
): Promise<{ value: T; prefix: string }> {
  try {
    return { value: await read(prefix), prefix };
  } catch (e) {
    if (!(e instanceof HttpError) || e.status !== 404) throw e;
    const tried = new Set([prefix]);
    for (const next of [await redirectPrefix(domain, `${prefix}${path}`), "/en"]) {
      if (tried.has(next)) continue;
      tried.add(next);
      try {
        return { value: await read(next), prefix: next };
      } catch (e2) {
        if (!(e2 instanceof HttpError) || e2.status !== 404) throw e2;
      }
    }
    throw e;
  }
}

/** Produto completo da loja de origem (/products/x.json), com o prefixo de língua. */
export async function fetchSourceProductJson<T>(domain: string, handle: string, prefix = ""): Promise<T> {
  const path = `/products/${encodeURIComponent(handle)}`;
  const { value } = await withPrefix(domain, path, prefix, (p) => getJson(`https://${domain}${p}${path}.json`));
  const product = (value as { product?: T }).product;
  if (!product) throw new Error("Produto não encontrado na loja de origem.");
  return product;
}

export async function fetchSourceProducts(
  link: ParsedSourceLink & { url?: string },
): Promise<FetchedSourceProduct[]> {
  const start = link.url ? localePrefix(link.url) : "";
  if (link.kind === "product") {
    const path = `/products/${encodeURIComponent(link.handle)}`;
    const { value, prefix } = await withPrefix(link.domain, path, start, (p) =>
      getJson(`https://${link.domain}${p}${path}.json`),
    );
    const product = (value as { product?: PublicProduct }).product;
    if (!product) throw new Error("Produto não encontrado na loja de origem.");
    return [toFetched(link.domain, product, prefix)];
  }
  const path = `/collections/${encodeURIComponent(link.handle)}`;
  const first = await withPrefix(link.domain, path, start, (p) =>
    getJson(`https://${link.domain}${p}${path}/products.json?limit=250&page=1`),
  );
  const prefix = first.prefix;
  const out: FetchedSourceProduct[] = [];
  for (let page = 1; page <= 8; page++) {
    const json = (
      page === 1 ? first.value : await getJson(`https://${link.domain}${prefix}${path}/products.json?limit=250&page=${page}`)
    ) as { products?: PublicProduct[] };
    const batch = json.products ?? [];
    out.push(...batch.map((p) => toFetched(link.domain, p, prefix)));
    if (batch.length < 250) break;
  }
  if (!out.length) throw new Error("A coleção de origem não tem produtos visíveis.");
  return out;
}

const storeCache = new Map<string, Promise<{ name: string; lang: string }>>();

/** Nome e língua com que a loja de origem se apresenta. Vazio quando não se consegue ler. */
export function fetchSourceStore(domain: string, prefix = ""): Promise<{ name: string; lang: string }> {
  const key = `${domain}${prefix}`;
  const hit = storeCache.get(key);
  if (hit) return hit;
  const get = (path: string) => fetch(`https://${domain}${path}`, { headers: { ...HEADERS, Accept: "*/*" }, cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(10_000) });
  const read = (async () => {
    const [name, lang] = await Promise.all([
      get("/meta.json").then(async (r) => (r.ok ? String(((await r.json()) as { name?: string }).name ?? "").trim() : "")).catch(() => ""),
      get(`${prefix}/`).then(async (r) => (r.ok ? (/<html\b[^>]*\slang\s*=\s*["']?([a-z]{2})\b/i.exec(await r.text())?.[1] ?? "").toLowerCase() : "")).catch(() => ""),
    ]);
    // Uma falha não fica guardada: tenta-se outra vez no produto seguinte.
    if (!name || !lang) storeCache.delete(key);
    return { name, lang };
  })();
  storeCache.set(key, read);
  return read;
}

/** Nome da coleção na loja de origem («Pulls d'hiver homme»). */
export async function fetchSourceCollectionTitle(domain: string, handle: string, prefix = ""): Promise<string> {
  const path = `/collections/${encodeURIComponent(handle)}`;
  const { value } = await withPrefix(domain, path, prefix, (p) => getJson(`https://${domain}${p}${path}.json`));
  return String((value as { collection?: { title?: string } }).collection?.title ?? "").trim();
}

/** Versão pequena da imagem quando vem do CDN da Shopify (poupa transferência). */
export function smallImageUrl(url: string, width = 128): string {
  if (!url) return url;
  try {
    const u = new URL(url);
    if (u.hostname.includes("shopify") || u.pathname.includes("/cdn/shop/")) {
      u.searchParams.set("width", String(width));
    }
    return u.toString();
  } catch {
    return url;
  }
}

/** Assinatura da imagem principal (ver image-hash.ts). null se não abrir. */
export async function imageHashFromUrl(url: string): Promise<string | null> {
  if (!url) return null;
  try {
    const res = await fetch(smallImageUrl(url, 256), {
      headers: { "User-Agent": HEADERS["User-Agent"] },
      cache: "no-store",
    });
    if (!res.ok) return null;
    const buf = Buffer.from(await res.arrayBuffer());
    const { data, info } = await sharp(buf)
      .flatten({ background: "#ffffff" })
      .resize(256, 256, { fit: "inside", withoutEnlargement: true })
      .removeAlpha()
      .raw()
      .toBuffer({ resolveWithObject: true });
    const box = contentBox(new Uint8Array(data), info.width, info.height);
    const cropped = await sharp(data, { raw: { width: info.width, height: info.height, channels: 3 } })
      .extract(box)
      .toBuffer();
    const raw = { raw: { width: box.width, height: box.height, channels: 3 as const } };
    const gray = await sharp(cropped, raw).resize(17, 16, { fit: "fill" }).grayscale().raw().toBuffer();
    const colors = await sharp(cropped, raw).resize(4, 4, { fit: "fill" }).removeAlpha().raw().toBuffer();
    return encodeSignature(
      dHashBits(new Uint8Array(gray.subarray(0, 17 * 16)), 17, 16),
      new Uint8Array(colors.subarray(0, 48)),
    );
  } catch {
    return null;
  }
}

/** Corre `fn` sobre `items` com no máximo `limit` em paralelo. */
export async function mapLimit<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  });
  await Promise.all(workers);
  return out;
}
