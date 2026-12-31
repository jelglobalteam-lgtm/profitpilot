import { imageType } from "@/lib/collection-flow/image-core";
import { linkKind } from "@/lib/radar/core";

/**
 * A imagem e a ligação da loja de um anúncio, que a API oficial da Meta não dá (ScrapeCreators, só leitura).
 * O que vem de um anúncio é escrito por estranhos: só se aceitam imagens dos servidores da Meta e ligações https normais.
 */
const API = "https://api.scrapecreators.com/v1/facebook/adLibrary/ad";
const TIMEOUT_MS = 25_000;
/** Uma imagem maior do que isto não é de um anúncio. */
const MAX_DOWNLOAD = 15 * 1024 * 1024;

export class MaterialError extends Error {
  /** true: os outros anúncios também vão falhar (chave ou créditos). */
  readonly fatal: boolean;
  constructor(message: string, fatal: boolean) {
    super(message);
    this.fatal = fatal;
  }
}

export type AdMaterial = { imageUrl: string; storeLink: string };
type Raw = Record<string, unknown>;
type Deps = { fetch?: typeof fetch; wait?: (ms: number) => Promise<void> };

const obj = (v: unknown): Raw => (v && typeof v === "object" && !Array.isArray(v) ? (v as Raw) : {});
const list = (v: unknown): Raw[] => (Array.isArray(v) ? v.map(obj) : []);

function httpsUrl(v: unknown): URL | null {
  if (typeof v !== "string" || v.length > 4000) return null;
  try {
    const u = new URL(v);
    return u.protocol === "https:" && !u.username && !u.password && !u.port ? u : null;
  } catch {
    return null;
  }
}

export function adImageUrl(v: unknown): string {
  const u = httpsUrl(v);
  return u && u.hostname.endsWith(".fbcdn.net") ? u.toString() : "";
}

const TRACKING = /^(utm_.*|fbclid|gclid|msclkid|ttclid|_kx|campaign_id|adset_id|ad_id)$/i;

/** Só coleções, produtos e páginas de uma loja, sem os códigos de campanha. «» se não servir. */
export function adStoreLink(v: unknown): string {
  let u = httpsUrl(v);
  // A Meta embrulha às vezes a ligação na dela.
  if (u && /^lm?\.facebook\.com$/.test(u.hostname)) u = httpsUrl(u.searchParams.get("u"));
  // Um nome com terminação de letras: nunca um endereço IP nem uma máquina interna.
  if (!u || !/^([a-z0-9-]+\.)+([a-z]{2,}|xn--[a-z0-9-]+)$/i.test(u.hostname) || /\.(local|internal|localhost)$/i.test(u.hostname)) return "";
  if (/(^|\.)(facebook|fb|instagram)\.com$/i.test(u.hostname) || /\{\{|%7B%7B/i.test(u.href)) return "";
  for (const k of [...u.searchParams.keys()]) if (TRACKING.test(k)) u.searchParams.delete(k);
  u.hash = "";
  const link = u.toString();
  return link.length <= 2000 && linkKind(link) ? link : "";
}

/** Num anúncio com várias versões, a imagem e a ligação estão nos cartões. */
export function toMaterial(body: Raw): AdMaterial {
  const s = obj(body.snapshot);
  const cards = list(s.cards);
  const images = [...list(s.images), ...cards].flatMap((i) => [i.original_image_url, i.resized_image_url]);
  const links = [s.link_url, ...cards.map((c) => c.link_url), ...(Array.isArray(s.extra_links) ? s.extra_links : [])];
  return { imageUrl: images.map(adImageUrl).find(Boolean) ?? "", storeLink: links.map(adStoreLink).find(Boolean) ?? "" };
}

/** Uma resposta com erro não gasta créditos. Só as falhas passageiras se repetem, uma vez. */
export async function readAdMaterial(adId: string, key: string, deps: Deps = {}): Promise<AdMaterial> {
  const call = deps.fetch ?? fetch;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  for (let i = 0; i < 2; i++) {
    if (i) await wait(2000);
    let r: Response;
    let body: Raw;
    try {
      r = await call(`${API}?${new URLSearchParams({ id: adId })}`, { headers: { "x-api-key": key }, signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
      body = obj(await r.json().catch(() => null));
    } catch {
      continue;
    }
    if (r.status === 401) throw new MaterialError("A chave do ScrapeCreators não é válida.", true);
    if (r.status === 402) throw new MaterialError("Os créditos do ScrapeCreators acabaram.", true);
    if (r.status >= 500) continue;
    if (!r.ok || !body.snapshot) throw new MaterialError("O anúncio não foi encontrado no ScrapeCreators.", false);
    // Nunca trazer a imagem de outro anúncio.
    if (body.adArchiveID != null && String(body.adArchiveID) !== adId) throw new MaterialError("O ScrapeCreators respondeu com outro anúncio.", false);
    return toMaterial(body);
  }
  throw new MaterialError("O ScrapeCreators não respondeu.", false);
}

export async function downloadAdImage(url: string, deps: Deps = {}): Promise<Buffer> {
  if (!adImageUrl(url)) throw new MaterialError("A imagem não vem da Meta.", false);
  const fail = new MaterialError("A imagem do anúncio não abriu.", false);
  let bytes: Buffer;
  try {
    const r = await (deps.fetch ?? fetch)(url, { redirect: "error", signal: AbortSignal.timeout(TIMEOUT_MS), cache: "no-store" });
    if (!r.ok || Number(r.headers.get("content-length") ?? 0) > MAX_DOWNLOAD) throw fail;
    bytes = Buffer.from(await r.arrayBuffer());
  } catch {
    throw fail;
  }
  if (bytes.length > MAX_DOWNLOAD || !imageType(bytes)) throw fail;
  return bytes;
}
