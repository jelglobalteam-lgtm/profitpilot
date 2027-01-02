/**
 * Regras do Radar de Anúncios (sem rede nem base de dados, para se poderem testar).
 * O gasto é sempre estimado: a Meta só mostra o alcance dos anúncios comerciais.
 */

/** Só na app: nunca vai para a Shopify, onde as etiquetas dos produtos se podem ver por fora. */
export const FOUND_BY_CLAUDE = "Found by Claude";
const FOUND_BY: Record<string, string> = { codex: "Found by Codex", gemini: "Found by Gemini" };
export const foundBy = (assistant: string) => FOUND_BY[assistant] ?? FOUND_BY_CLAUDE;
export const isFoundByAi = (tags: readonly string[]) => tags.some((t) => t === FOUND_BY_CLAUDE || Object.values(FOUND_BY).includes(t));
export const RADAR_ROUTINE = "radar";
/** Muda quando a conta do gasto mudar, para se saber como foi calculado um valor antigo. */
export const SPEND_FORMULA = "soma(alcance-ue)/1000*cpm;v2";

/** Filtros que se juntam, tiram e mudam na app. «lojas»: só para quem pesquisa lojas (o radar da Meta não vê visitas). */
export const RADAR_FILTERS = {
  minSpendEur: { label: "Gasto estimado mínimo", unit: "€", min: 1, max: 1_000_000, start: 1000, where: "anuncios", hint: "Soma das cópias do mesmo anúncio na mesma loja." },
  minReach: { label: "Alcance mínimo", unit: "pessoas", min: 1, max: 100_000_000, start: 100_000, where: "anuncios", hint: "Alcance na UE, somando as cópias dentro da mesma loja." },
  minPerDay: { label: "Alcance por dia mínimo", unit: "pessoas por dia", min: 1, max: 10_000_000, start: 5000, where: "anuncios", hint: "100 mil em 15 dias vale mais do que em 30." },
  minDays: { label: "Dias ativo, no mínimo", unit: "dias", min: 1, max: 365, start: 14, where: "anuncios", hint: "" },
  maxDays: { label: "Dias ativo, no máximo", unit: "dias", min: 1, max: 730, start: 60, where: "anuncios", hint: "Para ver só o que é recente." },
  minCopies: { label: "Cópias do anúncio, no mínimo", unit: "cópias", min: 2, max: 100, start: 3, where: "anuncios", hint: "" },
  minCountries: { label: "Países onde se repete, no mínimo", unit: "países", min: 2, max: 27, start: 2, where: "anuncios", hint: "O mesmo anúncio visto em vários dos países pesquisados." },
  minVisits: { label: "Visitas por mês para sugerir uma loja", unit: "visitas", min: 1, max: 1_000_000_000, start: 50_000, where: "lojas", hint: "Para as lojas encontradas no Google e no Trustpilot." },
  minTrackVisits: { label: "Visitas por mês para acompanhar uma loja", unit: "visitas", min: 1, max: 1_000_000_000, start: 20_000, where: "lojas", hint: "Guarda a loja nos concorrentes, sem sugerir nada." },
} as const;
export type FilterKey = keyof typeof RADAR_FILTERS;
export type RadarFilters = Partial<Record<FilterKey, number>>;
export const FILTER_KEYS = Object.keys(RADAR_FILTERS) as FilterKey[];
type SavedFilter = { key?: string | null; value?: number | null };
const isFilter = (k: unknown): k is FilterKey => typeof k === "string" && Object.hasOwn(RADAR_FILTERS, k);
const inRange = (k: FilterKey, v: unknown): v is number => typeof v === "number" && Number.isInteger(v) && v >= RADAR_FILTERS[k].min && v <= RADAR_FILTERS[k].max;

/** Os métodos de pesquisa por parte do link: a terminação do país e também .com. */
export const RADAR_METHODS = {
  colecoes: { label: "Meta, por coleção", path: "/collections" },
  produtos: { label: "Meta, por produto", path: "/products" },
  paginas: { label: "Meta, por página (advertorial)", path: "/pages" },
} as const;
export type RadarMethod = keyof typeof RADAR_METHODS;
export const METHOD_KEYS = Object.keys(RADAR_METHODS) as RadarMethod[];
export const isMethod = (v: unknown): v is RadarMethod => typeof v === "string" && Object.hasOwn(RADAR_METHODS, v);
/** Os que não passam pela Biblioteca da Meta: quem os faz é o assistente. */
export const ASSISTANT_METHODS = {
  estacao_oposta: "Estação oposta",
  lojas_google: "Lojas já identificadas (Google)",
  trustpilot: "Trustpilot",
  google_vpn: "Google noutro mercado",
  concorrente: "Concorrente da lista",
} as const;
/** O que só vale para um método. Segue com o contexto da pesquisa, para a tarefa agendada não ter de mudar. */
export const METHOD_RULES = {
  estacao_oposta:
    "Para vender na Europa a estação que vem a seguir, ver o que funcionou da última vez que essa estação passou em países com as estações trocadas: Austrália, Nova Zelândia, África do Sul, Chile, Argentina. " +
    "Os anúncios não precisam de estar ativos e os filtros de dias não se aplicam: a estação de lá já pode ter acabado. Conta quanto tempo correram e quanto gastaram nessa altura. " +
    "Nos anúncios que só passaram fora da UE, a Biblioteca da Meta só mostra os ativos; os parados veem-se no Winning Hunter. Se não o tiveres, usa os ativos e a página da loja, e diz que faltou ver os parados. " +
    "A coleção tem de continuar à venda na loja. Escreve em reason o país, a estação e as datas em que os anúncios correram. Se for o contrário, e a loja nossa vender num desses países, procura na Europa com a mesma regra.",
} as const;
export type AssistantMethod = keyof typeof ASSISTANT_METHODS;
export const isAssistantMethod = (v: unknown): v is AssistantMethod => typeof v === "string" && Object.hasOwn(ASSISTANT_METHODS, v);
/** Nestes, o sinal são as visitas da loja, e não o alcance dos anúncios. */
export const needsVisits = (m: AssistantMethod) => m === "lojas_google" || m === "trustpilot" || m === "google_vpn";
export const methodLabel = (m: string) => (isMethod(m) ? RADAR_METHODS[m].label : isAssistantMethod(m) ? ASSISTANT_METHODS[m] : m === "palavra" ? "Meta, por palavra" : "");

export const MAX_RESULTS = 50;
/** Quem põe a mesma peça em vários anúncios está a pôr-lhe mais dinheiro. Só se mostra: não deixa nada de fora. */
export const STRONG_COPIES = 3;
export const RADAR_DEFAULTS = { cpmEur: 10, limit: 10, filters: { minSpendEur: 1000, minDays: 14, minVisits: 50_000, minTrackVisits: 20_000 } as RadarFilters, countries: ["DE"], ignored: ["amazon", "breuninger", "zalando", "about you", "otto", "bestsecret", "temu", "shein"] };

/** O que está guardado, sem o que já não serve. Nada guardado: os de origem. Uma lista vazia é uma escolha. */
export function cleanFilters(saved: readonly SavedFilter[] | null | undefined): RadarFilters {
  if (!saved) return { ...RADAR_DEFAULTS.filters };
  const out: RadarFilters = {};
  for (const { key, value } of saved) if (isFilter(key) && inRange(key, value)) out[key] = value;
  return out;
}

export type RuleCheck = { key: FilterKey; label: string; value: string; rule: string; ok: boolean };
export type RuleInput = { source: string; method: string; spendEur: number | null; reach: number | null; perDay: number; days: number; versions: number; countries: readonly string[]; visits: number | null };
const whole = (n: number) => Math.round(n).toLocaleString("pt-PT");

/**
 * Cada regra ligada agora, com o valor da sugestão ao lado. Uma sugestão antiga pode já não cumprir:
 * os filtros mudam e os números atualizam-se. Nas que um assistente propôs só contam as visitas, e só nos métodos que as pedem.
 */
export function ruleChecks(s: RuleInput, filters: RadarFilters): RuleCheck[] {
  const values: Partial<Record<FilterKey, number | null>> =
    s.source === "radar"
      ? { minSpendEur: s.spendEur, minReach: s.reach, minPerDay: s.perDay || null, minDays: s.days || null, maxDays: s.days || null, minCopies: s.versions, minCountries: s.countries.length }
      : isAssistantMethod(s.method) && needsVisits(s.method) ? { minVisits: s.visits } : {};
  return FILTER_KEYS.flatMap((key) => {
    const limit = filters[key];
    if (!limit || !(key in values)) return [];
    const f = RADAR_FILTERS[key];
    const max = key === "maxDays";
    const v = values[key] ?? null;
    return [{
      key, label: RULE_LABEL[key], value: v == null ? "sem dados" : `${whole(v)} ${f.unit}`,
      rule: `${max ? "máximo" : "mínimo"} ${whole(limit)}`, ok: v != null && (max ? v <= limit : v >= limit),
    }];
  });
}
const RULE_LABEL: Record<FilterKey, string> = {
  minSpendEur: "Gasto estimado", minReach: "Alcance", minPerDay: "Alcance por dia", minDays: "Tempo ativo", maxDays: "Tempo ativo", minCopies: "Cópias do anúncio",
  minCountries: "Países", minVisits: "Visitas da loja por mês", minTrackVisits: "Visitas da loja por mês",
};

/** null = pode guardar-se. */
export function filterProblem(rows: readonly SavedFilter[]): string | null {
  for (const { key, value } of rows) {
    if (!isFilter(key)) return "Filtro desconhecido.";
    const f = RADAR_FILTERS[key];
    if (!inRange(key, value)) return `${f.label}: escreva um número inteiro entre ${f.min} e ${f.max}.`;
  }
  const f = cleanFilters(rows);
  return f.minDays && f.maxDays && f.minDays > f.maxDays ? "Os dias no mínimo não podem passar os dias no máximo." : null;
}

/** A etiqueta diz o gasto que se pediu nesse dia. */
export const radarTag = (f: RadarFilters) => (f.minSpendEur ? `Radar de Anúncios (+${f.minSpendEur}€)` : "Radar de Anúncios");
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
type Grouped = RadarAd & { versions: number; piece: string; countries: string[] };
export type RadarHit = Grouped & { days: number; perDay: number; spendEur: number };
export type RadarRules = { cpmEur: number; filters: RadarFilters; ignored: string[] };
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

/**
 * Junta as cópias da mesma peça dentro da mesma página: o alcance soma-se e conta-se desde a mais antiga.
 * Fica com o número da cópia mais forte. Lojas diferentes nunca se somam.
 */
export function groupAds(ads: RadarAd[]): Grouped[] {
  const byId = new Map<string, { ad: RadarAd; countries: Set<string> }>();
  for (const a of ads) {
    if (!a.id) continue;
    const seen = byId.get(a.id);
    if (seen) seen.countries.add(a.country);
    else byId.set(a.id, { ad: a, countries: new Set([a.country]) });
  }
  const pieces = new Map<string, { ad: RadarAd; countries: Set<string> }[]>();
  for (const x of byId.values()) {
    const piece = pieceKey(x.ad);
    pieces.set(piece, [...(pieces.get(piece) ?? []), x]);
  }
  return [...pieces].map(([piece, rows]) => {
    const best = rows.reduce((g, x) => ((x.ad.reach ?? 0) > (g.ad.reach ?? 0) ? x : g)).ad;
    const reaches = rows.flatMap((x) => (x.ad.reach == null ? [] : [x.ad.reach]));
    const starts = rows.map((x) => x.ad.start).filter(Boolean).sort();
    return {
      ...best, piece, versions: rows.length, start: starts[0] ?? "", reach: reaches.length ? reaches.reduce((n, r) => n + r, 0) : null,
      countries: [...new Set(rows.flatMap((x) => [...x.countries]))].sort(),
    };
  });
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
    // Sem alcance não há nada que medir; sem data, não se sabe há quanto tempo corre.
    if (m.spendEur == null || g.reach == null || !m.days) continue;
    const f = i.settings.filters;
    if (f.minSpendEur && m.spendEur < f.minSpendEur) continue;
    if (f.minReach && g.reach < f.minReach) continue;
    if (f.minPerDay && m.perDay < f.minPerDay) continue;
    if ((f.minDays && m.days < f.minDays) || (f.maxDays && m.days > f.maxDays)) continue;
    if ((f.minCopies && g.versions < f.minCopies) || (f.minCountries && g.countries.length < f.minCountries)) continue;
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

export type RunScope = { kind: "tudo" | "pais" | "palavra" | "concorrente" | "metodo"; value: string };
export type Target = { kind: "palavra" | "concorrente" | "metodo"; id: string; label: string; country: string; terms?: string; exact?: boolean; pageId?: string };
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

/** O que procurar: concorrentes primeiro; depois métodos e palavras, a começar pelo que não se vê há mais tempo. */
export function planTargets(i: { scope: RunScope; keywords: Keyword[]; competitors: Competitor[]; countries: string[]; methods: RadarMethod[]; methodSeen: Record<string, Date> }): Target[] {
  const { scope } = i;
  const oldest = <T extends { searchedAt: Date | null }>(rows: T[]) => [...rows].sort((a, b) => (a.searchedAt?.getTime() ?? 0) - (b.searchedAt?.getTime() ?? 0));
  const country = scope.kind === "pais" ? countryCode(scope.value) : null;
  if (scope.kind === "pais" && !country) return [];
  const all = scope.kind === "tudo" || scope.kind === "pais";
  const where = (text: string) => (country ? [country] : countriesOf(text, i.countries));
  const comps = all || scope.kind === "concorrente" ? oldest(i.competitors).filter((c) => c.pageId && (all || c.id === scope.value)) : [];
  const words = all || scope.kind === "palavra" ? i.keywords.filter((k) => k.text.trim() && (all || k.id === scope.value)) : [];
  const methods = scope.kind === "metodo" ? METHOD_KEYS.filter((m) => m === scope.value) : all ? i.methods : [];
  const rest = oldest([
    ...methods.flatMap((m) => where("").flatMap((cc) => [cc.toLowerCase(), "com"].map((tld) => {
      const id = `${m}_${cc}_${tld}`;
      return { searchedAt: i.methodSeen[id] ?? null, targets: [{ kind: "metodo", id, label: RADAR_METHODS[m].label, country: cc, terms: `.${tld}${RADAR_METHODS[m].path}`, exact: true } as Target] };
    }))),
    ...words.map((k) => ({ searchedAt: k.searchedAt, targets: where(k.country).map((cc): Target => ({ kind: "palavra", id: k.id, label: k.text, country: cc, terms: k.text })) })),
  ]);
  return [
    ...comps.flatMap((c) => where(c.country).map((cc): Target => ({ kind: "concorrente", id: c.id, label: c.name, country: cc, pageId: c.pageId }))),
    ...rest.flatMap((x) => x.targets),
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
