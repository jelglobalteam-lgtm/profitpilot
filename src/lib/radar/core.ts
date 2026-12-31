/**
 * Regras do Radar de Anúncios (sem rede nem base de dados, para se poderem testar).
 * O gasto é sempre estimado: a Meta só mostra o alcance dos anúncios comerciais.
 */

export const RADAR_TAG = "Radar de Anúncios (+1000€)";
/** Só na app: nunca vai para a Shopify, onde as etiquetas dos produtos se podem ver por fora. */
export const FOUND_BY_CLAUDE = "Found by Claude";
const FOUND_BY: Record<string, string> = { codex: "Found by Codex", gemini: "Found by Gemini" };
export const foundBy = (assistant: string) => FOUND_BY[assistant] ?? FOUND_BY_CLAUDE;
export const isFoundByAi = (tags: readonly string[]) => tags.some((t) => t === FOUND_BY_CLAUDE || Object.values(FOUND_BY).includes(t));
export const RADAR_ROUTINE = "radar";
/** Muda quando a conta do gasto mudar, para se saber como foi calculado um valor antigo. */
export const SPEND_FORMULA = "alcance-ue/1000*cpm;v1";
export const RADAR_LIMIT = 10;
/** Quem põe a mesma peça em vários anúncios está a pôr-lhe mais dinheiro. Só se mostra: não deixa nada de fora. */
export const STRONG_COPIES = 3;
export const RADAR_DEFAULTS = { cpmEur: 10, minSpendEur: 1000, minDays: 14, countries: ["DE"], ignored: ["amazon", "breuninger", "zalando", "about you", "otto", "bestsecret", "temu", "shein"] };
/** Países onde a Meta mostra o alcance dos anúncios comerciais. */
export const EU_COUNTRIES = ["AT", "BE", "BG", "CY", "CZ", "DE", "DK", "EE", "ES", "FI", "FR", "GR", "HR", "HU", "IE", "IT", "LT", "LU", "LV", "MT", "NL", "PL", "PT", "RO", "SE", "SI", "SK"] as const;

export type RadarAd = {
  id: string;
  pageId: string;
  pageName: string;
  country: string;
  /** aaaa-mm-dd */
  start: string;
  stop: string | null;
  reach: number | null;
  title: string;
  body: string;
  domain: string;
};
export type RadarHit = RadarAd & { versions: number; days: number; perDay: number; spendEur: number; piece: string };
export type RadarRules = { cpmEur: number; minSpendEur: number; minDays: number; ignored: string[] };
export type LinkKind = "collection" | "product" | "page";

export function estimatedSpend(reach: number | null, cpmEur: number): number | null {
  return reach == null || !Number.isFinite(reach) || reach < 0 ? null : (reach / 1000) * cpmEur;
}

const DAY = 86_400_000;
const dayMs = (key: string) => (/^\d{4}-\d{2}-\d{2}$/.test(key) ? Date.parse(`${key}T00:00:00Z`) : NaN);

export function adMetrics(ad: RadarAd, today: string, cpmEur: number): { days: number; perDay: number; spendEur: number | null } {
  const from = dayMs(ad.start);
  const now = dayMs(today);
  const stop = ad.stop ? dayMs(ad.stop) : NaN;
  const to = Number.isFinite(stop) ? Math.min(stop, now) : now;
  const days = Number.isFinite(from) && to >= from ? Math.round((to - from) / DAY) + 1 : 0;
  return { days, perDay: days && ad.reach ? Math.round(ad.reach / days) : 0, spendEur: estimatedSpend(ad.reach, cpmEur) };
}

const plain = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

/** A mesma peça da mesma página, mesmo com outro número de anúncio. Num anúncio de catálogo o título é um modelo: conta o texto. */
export function pieceKey(ad: Pick<RadarAd, "pageId" | "title" | "body" | "id">): string {
  const title = ad.title.includes("{{") ? "" : plain(ad.title);
  return `${ad.pageId}|${(title || plain(ad.body) || ad.id).slice(0, 160)}`;
}

/** Junta as versões da mesma peça e fica com a de maior alcance. */
export function groupAds(ads: RadarAd[]): Array<RadarAd & { versions: number; piece: string }> {
  const byId = new Map<string, RadarAd>();
  for (const a of ads) if (a.id && !byId.has(a.id)) byId.set(a.id, a);
  const out = new Map<string, RadarAd & { versions: number; piece: string }>();
  for (const a of byId.values()) {
    const piece = pieceKey(a);
    const g = out.get(piece);
    const versions = (g?.versions ?? 0) + 1;
    out.set(piece, { ...(g && (g.reach ?? 0) >= (a.reach ?? 0) ? g : a), versions, piece });
  }
  return [...out.values()];
}

/** Uma entrada com ponto é um domínio (apanha subdomínios); sem ponto, é uma palavra no nome da página ou no domínio. */
export function isIgnored(ad: Pick<RadarAd, "pageName" | "domain">, ignored: string[]): boolean {
  const host = plain(ad.domain).replace(/^www\./, "");
  const name = ` ${plain(ad.pageName).replace(/[^a-z0-9]+/g, " ")} `;
  return ignored.some((raw) => {
    const k = plain(raw).replace(/^https?:\/\//, "").replace(/^www\./, "").replace(/\/.*$/, "");
    if (!k) return false;
    if (k.includes(".")) return host === k || host.endsWith(`.${k}`);
    return name.includes(` ${k.replace(/[^a-z0-9]+/g, " ")} `) || host.split(".").includes(k.replace(/\s/g, ""));
  });
}

export function selectAds(i: { ads: RadarAd[]; today: string; settings: RadarRules; seenAds: Set<string>; seenPieces: Set<string>; limit: number }): RadarHit[] {
  const hits: RadarHit[] = [];
  for (const g of groupAds(i.ads)) {
    if (i.seenAds.has(g.id) || i.seenPieces.has(g.piece) || isIgnored(g, i.settings.ignored)) continue;
    const m = adMetrics(g, i.today, i.settings.cpmEur);
    if (m.spendEur == null || m.spendEur < i.settings.minSpendEur || m.days < i.settings.minDays) continue;
    hits.push({ ...g, days: m.days, perDay: m.perDay, spendEur: m.spendEur });
  }
  return hits.sort((a, b) => b.spendEur - a.spendEur || b.perDay - a.perDay || b.versions - a.versions).slice(0, i.limit);
}

export function linkKind(url: string): LinkKind | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol)) return null;
  if (/\/products\/[^/]+/.test(u.pathname)) return "product";
  if (/\/collections\/[^/]+/.test(u.pathname)) return "collection";
  return /\/pages\/[^/]+/.test(u.pathname) ? "page" : null;
}

export const LINK_KIND_LABEL: Record<LinkKind, string> = { collection: "Coleção", product: "Produto", page: "Página" };

/** O número da página de Facebook, escrito sozinho ou dentro de uma ligação da Biblioteca de Anúncios. */
export function pageIdFrom(v: string): string | null {
  const t = v.trim();
  if (/^\d{5,20}$/.test(t)) return t;
  return /[?&]view_all_page_id=(\d{5,20})/.exec(t)?.[1] ?? /facebook\.com\/(?:profile\.php\?id=)?(\d{5,20})\/?(?:$|\?)/.exec(t)?.[1] ?? null;
}

export const adLibraryUrl = (adId: string) => `https://www.facebook.com/ads/library/?id=${encodeURIComponent(adId)}`;

export type RunScope = { kind: "tudo" | "pais" | "palavra" | "concorrente"; value: string };
export type Target = { kind: "palavra" | "concorrente"; id: string; label: string; country: string; terms?: string; pageId?: string };
type Keyword = { id: string; text: string; country: string; searchedAt: Date | null };
type Competitor = { id: string; name: string; pageId: string; country: string; searchedAt: Date | null };

let names: Map<string, string> | null = null;
/** «DE», «Alemanha» ou «Germany» → DE. null se não for um país da UE. */
export function countryCode(v: string): string | null {
  const t = plain(v);
  if (!t) return null;
  if (!names) {
    names = new Map(EU_COUNTRIES.map((c) => [c.toLowerCase(), c]));
    for (const lang of ["pt-PT", "en", "de"]) {
      const d = new Intl.DisplayNames([lang], { type: "region" });
      for (const c of EU_COUNTRIES) names.set(plain(d.of(c) ?? c), c);
    }
  }
  return names.get(t) ?? null;
}

/** O país escrito na palavra ou no concorrente; sem um que se reconheça, os das definições. */
function countriesOf(text: string, fallback: string[]): string[] {
  const own = [...new Set(text.split(/[,;/]+/).map(countryCode).filter((c): c is string => !!c))];
  return own.length ? own : fallback;
}

/** O que procurar: concorrentes primeiro, e dentro de cada grupo o que não se vê há mais tempo. */
export function planTargets(i: { scope: RunScope; keywords: Keyword[]; competitors: Competitor[]; countries: string[] }): Target[] {
  const { scope } = i;
  const oldest = <T extends { searchedAt: Date | null }>(rows: T[]) => [...rows].sort((a, b) => (a.searchedAt?.getTime() ?? 0) - (b.searchedAt?.getTime() ?? 0));
  const country = scope.kind === "pais" ? countryCode(scope.value) : null;
  if (scope.kind === "pais" && !country) return [];
  const where = (text: string) => (country ? [country] : countriesOf(text, i.countries));
  const comps = scope.kind === "palavra" ? [] : oldest(i.competitors).filter((c) => c.pageId && (scope.kind !== "concorrente" || c.id === scope.value));
  const words = scope.kind === "concorrente" ? [] : oldest(i.keywords).filter((k) => k.text.trim() && (scope.kind !== "palavra" || k.id === scope.value));
  return [
    ...comps.flatMap((c) => where(c.country).map((cc): Target => ({ kind: "concorrente", id: c.id, label: c.name, country: cc, pageId: c.pageId }))),
    ...words.flatMap((k) => where(k.country).map((cc): Target => ({ kind: "palavra", id: k.id, label: k.text, country: cc, terms: k.text }))),
  ];
}

/** Uma pesquisa parada há mais disto foi cortada a meio (a função pára aos 5 minutos) e deixa de bloquear as seguintes. */
export const RUN_STALE_MS = 10 * 60_000;
export const TOKEN_WARN_DAYS = 7;

export function tokenWarning(expiresAt: Date | null, now: Date): string | null {
  if (!expiresAt) return null;
  const left = expiresAt.getTime() - now.getTime();
  if (left <= 0) return "A chave da Meta expirou. O radar não pesquisa até haver outra.";
  const days = Math.ceil(left / DAY);
  return days <= TOKEN_WARN_DAYS ? `A chave da Meta expira ${days === 1 ? "amanhã" : `daqui a ${days} dias`}. É preciso criar outra.` : null;
}
