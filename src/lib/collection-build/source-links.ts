/** Links de origem colados na montagem: coleção ou produto de uma loja Shopify. */

export type ParsedSourceLink = {
  kind: "collection" | "product";
  domain: string;
  handle: string;
};

function decodeHandle(raw: string): string {
  try {
    return decodeURIComponent(raw).trim().toLowerCase();
  } catch {
    return raw.trim().toLowerCase();
  }
}

export function parseSourceLink(raw: string): ParsedSourceLink | null {
  const text = raw.trim();
  if (!text) return null;
  let url: URL;
  try {
    url = new URL(/^https?:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    return null;
  }
  const domain = url.hostname.toLowerCase();
  if (!domain.includes(".")) return null;
  const product = /\/products\/([^/?#]+)/i.exec(url.pathname);
  if (product) return { kind: "product", domain, handle: decodeHandle(product[1]) };
  const collection = /\/collections\/([^/?#]+)/i.exec(url.pathname);
  if (collection) {
    return { kind: "collection", domain, handle: decodeHandle(collection[1]) };
  }
  return null;
}

export function sourceLinkUrl(link: ParsedSourceLink): string {
  return `https://${link.domain}/${link.kind === "product" ? "products" : "collections"}/${link.handle}`;
}
