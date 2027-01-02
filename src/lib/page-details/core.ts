/** Regras de «Copiar pormenores» (sem rede nem base de dados, para se poderem testar). */

/** Muitos pormenores de uma vez já não são pormenores: é outra página. */
export const MAX_DETAILS = 12;
export const MAX_CODE = 40_000;

const KINDS: [RegExp, string][] = [
  [/review|loox|judgeme|jdgm|stamped|okendo|yotpo|trustpilot|rating|testimonial|avalia/i, "Avaliações"],
  [/size-?(chart|guide|table)|sizing|groessen|tabella-taglie/i, "Tabela de tamanhos"],
  [/gallery|media-gallery|slideshow|carousel|product__media|thumbnail/i, "Galeria de fotografias"],
  [/variant|swatch|option-selector|product-form__input/i, "Escolha de cor e tamanho"],
  [/bundle|quantity-?break|kaching|upsell|volume/i, "Ofertas por quantidade"],
  [/accordion|collapsible|faq|tabs?\b/i, "Texto que abre e fecha"],
  [/trust|badge|guarantee|payment-?icon|benefit|usp|icon-with-text/i, "Selos de confiança"],
  [/sticky/i, "Barra fixa de compra"],
  [/related|recommend|also-like|complementary/i, "Produtos relacionados"],
  [/price/i, "Preço"],
  [/countdown|stock|urgency|delivery|shipping|estimated/i, "Entrega e stock"],
  [/announcement|marquee/i, "Faixa de aviso"],
  [/image-with-text|multicolumn|rich-text|comparison/i, "Bloco de texto e imagem"],
];
/** Nome do bloco pelo código da página, para ninguém ter de escrever. */
export const detailLabel = (hint: string) => KINDS.find(([re]) => re.test(hint))?.[1] ?? "Bloco da página";

/** O que se guarda de cada elemento: a forma, e nunca o texto inteiro, as fotografias ou as ligações da outra loja. */
export type Shape = { t: string; c?: string; w?: number; h?: number; s?: Record<string, string>; x?: string; k?: Shape[] };
const STYLE_KEYS = new Set(["display", "flexDirection", "gap", "gridTemplateColumns", "justifyContent", "alignItems", "textAlign", "fontSize", "fontWeight", "lineHeight", "color", "backgroundColor", "border", "borderRadius", "padding", "margin", "boxShadow", "position", "overflowX", "aspectRatio", "textTransform"]);
const MAX_NODES = 120;
const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? Math.max(0, Math.min(20_000, Math.round(v))) : undefined);

/** A forma vem de dentro da página de outra loja: refaz-se aqui só com o que se conhece. */
export function cleanShape(raw: unknown): Shape | null {
  let left = MAX_NODES;
  const walk = (v: unknown, depth: number): Shape | null => {
    if (!v || typeof v !== "object" || depth > 12 || left <= 0) return null;
    const n = v as Record<string, unknown>;
    if (typeof n.t !== "string" || !/^[a-z][a-z0-9-]{0,40}$/.test(n.t)) return null;
    left--;
    const out: Shape = { t: n.t };
    if (typeof n.c === "string" && n.c) out.c = n.c.replace(/[^\w\- ]/g, "").slice(0, 80);
    out.w = num(n.w);
    out.h = num(n.h);
    if (n.s && typeof n.s === "object") {
      const s = Object.entries(n.s as Record<string, unknown>).filter(([k, x]) => STYLE_KEYS.has(k) && typeof x === "string" && !/url\(/i.test(x)).map(([k, x]) => [k, String(x).slice(0, 80)]);
      if (s.length) out.s = Object.fromEntries(s);
    }
    if (typeof n.x === "string" && n.x) out.x = n.x.replace(/\s+/g, " ").slice(0, 24);
    const kids = (Array.isArray(n.k) ? n.k : []).slice(0, 30).flatMap((k) => walk(k, depth + 1) ?? []);
    if (kids.length) out.k = kids;
    return out;
  };
  return walk(raw, 0);
}

export const selectorOk = (s: unknown): s is string => typeof s === "string" && s.length > 0 && s.length <= 600 && !/[<>{}]{2}|[{}<]/.test(s);

/** Um pormenor carregado como captura não tem sítio na página: fica com este prefixo em vez do seletor. */
export const SHOT = "captura:";
export const isShot = (selector: string) => selector.startsWith(SHOT);

/** O que o assistente prepara é só forma: sem código a correr, sem ficheiros de fora e sem Liquid. */
export function codeProblem(html: string, css: string): string | null {
  if (!html.trim()) return "Falta o HTML.";
  if (html.length + css.length > MAX_CODE) return `O código passa os ${MAX_CODE} caracteres.`;
  if (/<\s*\/?\s*(script|iframe|object|embed|form|style|link|meta|base|template|textarea|title|noscript)\b/i.test(html)) return "O HTML não pode ter scripts, formulários, iframes nem folhas de estilo. O CSS vai no campo css.";
  if (/[\s"'/]on[a-z]+\s*=|javascript:|data:text/i.test(html)) return "O HTML não pode ter código a correr.";
  if (/\b(src|srcset|href|action|poster|xlink:href)\s*=/i.test(html)) return "O HTML não pode ter imagens nem ligações: use um bloco de cor com o nome do que lá vai.";
  if (/\{\{|\{%/.test(html + css)) return "Sem Liquid: escreva entre parênteses retos o que entra em cada sítio, como [texto da avaliação].";
  if (/@import|url\s*\(|expression\s*\(|<|\\/i.test(css)) return "O CSS não pode carregar ficheiros de fora.";
  if (/(^|[},])\s*(html|body|\*|:root|main|header|footer|a|p|h[1-6]|img|button|ul|li|div|section|span)\s*[,{:]/i.test(css)) return "Todas as regras de CSS têm de começar pela classe do bloco, para não mexer no resto da página.";
  return null;
}

/** Para colar num bloco «Liquid personalizado» do editor de temas. */
export const themeCode = (d: { html: string; css: string }) => `<style>\n${d.css.trim()}\n</style>\n${d.html.trim()}\n`;
export const previewDoc = (d: { html: string; css: string }) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;padding:16px;font-family:system-ui,sans-serif;color:#111;background:#fff}${d.css}</style>${d.html}`;

/** Publicidade e estatísticas da outra loja: a nossa visita não tem de contar para elas. */
const TRACKERS = /facebook\.net|fbevents|fbq\(|googletagmanager|google-analytics|gtag\(|doubleclick|googleads|tiktok|ttq\.|pinimg|pintrk|snap\.licdn|sc-static|clarity\.ms|hotjar|klaviyo|criteo|bing\.com|taboola|outbrain|triplewhale|web-pixels|webPixels|trekkie|shopify-analytics|ShopifyAnalytics|monorail|northbeam|attentive|privy|cookiebot|onetrust|customer-privacy|consent-tracking/i;

/** A página da outra loja, pronta a abrir isolada na app: endereços completos, sem publicidade e com o marcador. */
export function mirrorHtml(html: string, url: string, picker: string): string {
  const clean = html
    .replace(/<script\b[^>]*>[\s\S]*?<\/script\s*>/gi, (s) => (/type\s*=\s*["']?application\/(ld\+)?json/i.test(s) ? s : TRACKERS.test(s) ? "" : s))
    .replace(/<noscript\b[^>]*>[\s\S]*?<\/noscript\s*>/gi, "")
    .replace(/<meta\b[^>]*http-equiv[^>]*>/gi, "")
    .replace(/<base\b[^>]*>/gi, "");
  const safe = url.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;");
  const head = `<base href="${safe}"><script>${picker}</script>`;
  return /<head\b[^>]*>/i.test(clean) ? clean.replace(/<head\b[^>]*>/i, (m) => `${m}${head}`) : `${head}${clean}`;
}

/** O endereço tem de ser de uma loja na internet, e nunca de dentro de uma rede. */
export function publicHttps(raw: string): URL | null {
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  const h = u.hostname;
  if (u.protocol !== "https:" || u.port || u.username || !/^[a-z0-9.-]+\.[a-z]{2,}$/i.test(h) || /\.(local|internal|localhost|lan|home|arpa)$/i.test(h)) return null;
  return u;
}

/** O que a página isolada pode fazer. Sem allow-same-origin: não vê a sessão nem os dados da app. */
export const MIRROR_CSP = [
  "sandbox allow-scripts", "default-src https: data: blob:", "script-src https: 'unsafe-inline' 'unsafe-eval' blob:", "style-src https: 'unsafe-inline'", "img-src https: data: blob:",
  "font-src https: data:", "connect-src https:", "form-action 'none'", "frame-ancestors 'self'",
].join("; ");
