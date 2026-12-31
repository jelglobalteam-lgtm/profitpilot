import type { RadarAd } from "@/lib/radar/core";

/**
 * Biblioteca de Anúncios da Meta (API oficial, só leitura). A chave vai no cabeçalho e nunca aparece num erro.
 * A API não dá a imagem nem a ligação completa da loja: quem aprova junta-as à mão.
 */
const BASE = "https://graph.facebook.com/v27.0";
const FIELDS = "id,page_id,page_name,ad_delivery_start_time,ad_delivery_stop_time,ad_creative_link_captions,ad_creative_link_titles,ad_creative_bodies,eu_total_reach";
/** Limites de pedidos e falhas passageiras: espera-se e tenta-se outra vez. */
const RETRY_CODES = new Set([1, 2, 4, 17, 32, 341, 613]);

export class MetaError extends Error {
  /** true: nenhuma outra pesquisa vai funcionar (chave ou limite). */
  readonly fatal: boolean;
  constructor(message: string, fatal: boolean) {
    super(message);
    this.fatal = fatal;
  }
}

export type MetaQuery = { country: string; terms?: string; /** As palavras seguidas, tal como estão. */ exact?: boolean; pageId?: string; startedUntil: string; pages: number };
type Raw = Record<string, unknown>;
type Deps = { fetch?: typeof fetch; wait?: (ms: number) => Promise<void> };

const first = (v: unknown) => (Array.isArray(v) && typeof v[0] === "string" ? v[0] : "");
const day = (v: unknown) => (typeof v === "string" ? v.slice(0, 10) : "");

export function toRadarAd(r: Raw, country: string): RadarAd | null {
  if (typeof r.id !== "string" || !r.id) return null;
  const reach = Number(r.eu_total_reach);
  return {
    id: r.id,
    pageId: String(r.page_id ?? ""),
    pageName: String(r.page_name ?? ""),
    country,
    start: day(r.ad_delivery_start_time),
    stop: day(r.ad_delivery_stop_time) || null,
    reach: r.eu_total_reach == null || !Number.isFinite(reach) ? null : reach,
    title: first(r.ad_creative_link_titles).slice(0, 300),
    body: first(r.ad_creative_bodies).slice(0, 1000),
    domain: first(r.ad_creative_link_captions).toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").slice(0, 200),
  };
}

function problem(status: number, e: { code?: number; error_subcode?: number } | undefined): MetaError {
  if (e?.code === 190) return new MetaError("A chave da Meta expirou ou foi anulada. É preciso criar outra.", true);
  if (e?.code === 10 || e?.code === 200 || e?.error_subcode === 2332002) return new MetaError("A conta da Meta não tem acesso à Biblioteca de Anúncios.", true);
  if (e?.code != null && RETRY_CODES.has(e.code)) return new MetaError("A Meta pediu para esperar (limite de pedidos).", true);
  return new MetaError(`A Meta recusou a pesquisa (${status}${e?.code ? `, código ${e.code}` : ""}).`, false);
}

async function get(path: string, params: Record<string, string>, token: string, deps: Deps): Promise<Raw> {
  const call = deps.fetch ?? fetch;
  const wait = deps.wait ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  let last = new MetaError("A Meta não respondeu.", false);
  for (let i = 0; i < 3; i++) {
    if (i) await wait(i * 3000);
    let r: Response;
    let body: Raw;
    try {
      r = await call(`${BASE}/${path}?${new URLSearchParams(params)}`, { headers: { Authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(30_000), cache: "no-store" });
      body = (await r.json()) as Raw;
    } catch {
      // Sem o texto do erro: podia trazer o endereço do pedido.
      last = new MetaError("A Meta não respondeu.", false);
      continue;
    }
    if (r.ok) return body;
    const e = body.error as { code?: number; error_subcode?: number } | undefined;
    last = problem(r.status, e);
    if (r.status < 500 && !(e?.code != null && RETRY_CODES.has(e.code))) break;
  }
  throw last;
}

/** Anúncios ativos, só com imagem, que começaram até `startedUntil`. A Meta mostra primeiro os mais recentes. */
export async function searchAds(q: MetaQuery, token: string, deps: Deps = {}): Promise<RadarAd[]> {
  const out: RadarAd[] = [];
  let after = "";
  for (let i = 0; i < q.pages; i++) {
    const body = await get(
      "ads_archive",
      {
        ad_reached_countries: JSON.stringify([q.country]),
        ad_type: "ALL",
        ad_active_status: "ACTIVE",
        media_type: "IMAGE",
        ad_delivery_date_max: q.startedUntil,
        fields: FIELDS,
        limit: "100",
        ...(q.pageId ? { search_page_ids: JSON.stringify([q.pageId]) } : { search_terms: (q.terms ?? "").slice(0, 100), ...(q.exact ? { search_type: "KEYWORD_EXACT_PHRASE" } : {}) }),
        ...(after ? { after } : {}),
      },
      token,
      deps,
    );
    for (const r of Array.isArray(body.data) ? (body.data as Raw[]) : []) {
      const ad = toRadarAd(r, q.country);
      if (ad) out.push(ad);
    }
    // Só o cursor: o endereço que a Meta dá para a página seguinte traz a chave.
    const paging = body.paging as { next?: string; cursors?: { after?: string } } | undefined;
    after = paging?.next ? (paging.cursors?.after ?? "") : "";
    if (!after) break;
  }
  return out;
}

/** Até quando a chave funciona. null se a Meta não disser. */
export async function tokenExpiry(token: string, deps: Deps = {}): Promise<Date | null> {
  try {
    const d = (await get("debug_token", { input_token: token }, token, deps)).data as { expires_at?: number; data_access_expires_at?: number } | undefined;
    const times = [d?.expires_at, d?.data_access_expires_at].filter((t): t is number => typeof t === "number" && t > 0);
    return times.length ? new Date(Math.min(...times) * 1000) : null;
  } catch {
    return null;
  }
}
