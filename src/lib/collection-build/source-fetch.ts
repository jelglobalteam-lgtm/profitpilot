import "server-only";

import sharp from "sharp";
import { contentBox, dHashBits, encodeSignature } from "@/lib/collection-build/image-hash";
import type { ParsedSourceLink } from "@/lib/collection-build/source-links";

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

function toFetched(domain: string, p: PublicProduct): FetchedSourceProduct {
  const src = p.images?.[0]?.src ?? p.image?.src ?? "";
  return {
    key: `${domain}:${p.id}`,
    sourceId: String(p.id),
    handle: String(p.handle ?? ""),
    title: String(p.title ?? ""),
    imageUrl: src.startsWith("//") ? `https:${src}` : src,
    price: Number(p.variants?.[0]?.price ?? 0) || 0,
  };
}

async function getJson(url: string): Promise<unknown> {
  const res = await fetch(url, { headers: HEADERS, cache: "no-store", redirect: "follow" });
  if (!res.ok) throw new Error(`${new URL(url).hostname} respondeu ${res.status}.`);
  return res.json();
}

export async function fetchSourceProducts(
  link: ParsedSourceLink,
): Promise<FetchedSourceProduct[]> {
  if (link.kind === "product") {
    const json = (await getJson(
      `https://${link.domain}/products/${encodeURIComponent(link.handle)}.json`,
    )) as { product?: PublicProduct };
    if (!json.product) throw new Error("Produto não encontrado na loja de origem.");
    return [toFetched(link.domain, json.product)];
  }
  const out: FetchedSourceProduct[] = [];
  for (let page = 1; page <= 8; page++) {
    const json = (await getJson(
      `https://${link.domain}/collections/${encodeURIComponent(link.handle)}/products.json?limit=250&page=${page}`,
    )) as { products?: PublicProduct[] };
    const batch = json.products ?? [];
    out.push(...batch.map((p) => toFetched(link.domain, p)));
    if (batch.length < 250) break;
  }
  if (!out.length) throw new Error("A coleção de origem não tem produtos visíveis.");
  return out;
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
