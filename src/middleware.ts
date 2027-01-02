import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";

const SESSION_COOKIE = "pp_session";

const AUTH_PATHS = new Set(["/login", "/registo"]);

/** Páginas públicas (exigidas pela Google para o ecrã de consentimento OAuth). */
const PUBLIC_PATHS = new Set(["/privacidade", "/termos"]);

const PUBLIC_FILE = /\.(?:svg|png|jpg|jpeg|gif|webp|ico|woff2?)$/i;

function hasSession(request: NextRequest): boolean {
  return Boolean(request.cookies.get(SESSION_COOKIE)?.value);
}

function applySecurityHeaders(response: NextResponse): NextResponse {
  response.headers.set("X-Frame-Options", "DENY");
  response.headers.set("X-Content-Type-Options", "nosniff");
  response.headers.set("Referrer-Policy", "strict-origin-when-cross-origin");
  response.headers.set(
    "Permissions-Policy",
    "camera=(), microphone=(), geolocation=()",
  );
  // CSP base — Next precisa de inline scripts/styles; restringe origens e frames.
  response.headers.set(
    "Content-Security-Policy",
    [
      "default-src 'self'",
      "base-uri 'self'",
      "form-action 'self'",
      "frame-ancestors 'none'",
      "object-src 'none'",
      "script-src 'self' 'unsafe-inline' 'unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob: https:",
      "font-src 'self' data:",
      "connect-src 'self' https:",
      "worker-src 'self'",
      "manifest-src 'self'",
    ].join("; "),
  );
  if (process.env.NODE_ENV === "production") {
    response.headers.set(
      "Strict-Transport-Security",
      "max-age=63072000; includeSubDomains; preload",
    );
  }
  return response;
}

export function middleware(request: NextRequest) {
  const { pathname } = request.nextUrl;

  if (
    pathname.startsWith("/_next") ||
    pathname === "/manifest.webmanifest" ||
    pathname === "/sw.js" ||
    PUBLIC_FILE.test(pathname)
  ) {
    return applySecurityHeaders(NextResponse.next());
  }

  // Cron e webhooks — autenticação própria na route (HMAC / CRON_SECRET).
  if (
    pathname.startsWith("/api/cron/") ||
    pathname.startsWith("/api/mcp/") ||
    // Agentes: chave própria no cabeçalho, verificada na route.
    pathname === "/api/agents" ||
    // Pacote da agência: a ligação privada é a chave, verificada na página e na route.
    pathname.startsWith("/api/entrega/") ||
    pathname.startsWith("/api/webhooks/") ||
    // Ponte WhatsApp no GitHub Actions (token OIDC do GitHub verificado na route).
    pathname === "/api/whatsapp/ponte" ||
    // Envio de fotografias de clientes pela rotina (chave própria na route; o GET /api/cs-images/<id> exige sessão).
    pathname === "/api/cs-images"
  ) {
    return applySecurityHeaders(NextResponse.next());
  }

  if (pathname.startsWith("/entrega/")) {
    const response = applySecurityHeaders(NextResponse.next());
    // A ligação é secreta: não vai no «referer» nem fica em motores de busca.
    response.headers.set("Referrer-Policy", "no-referrer");
    response.headers.set("X-Robots-Tag", "noindex, nofollow");
    response.headers.set("Cache-Control", "no-store");
    return response;
  }

  const authed = hasSession(request);

  // /login e /registo: NÃO redirecionar só porque existe cookie.
  // Cookie inválido/órfão (sem membership) causava loop infinito login↔dashboard.
  if (AUTH_PATHS.has(pathname) || PUBLIC_PATHS.has(pathname)) {
    return applySecurityHeaders(NextResponse.next());
  }

  if (!authed) {
    if (pathname.startsWith("/api/")) {
      return applySecurityHeaders(
        NextResponse.json({ error: "Não autenticado." }, { status: 401 }),
      );
    }
    const login = new URL("/login", request.url);
    if (pathname !== "/") {
      login.searchParams.set("next", pathname + request.nextUrl.search);
    }
    return applySecurityHeaders(NextResponse.redirect(login));
  }

  // Página de outra loja, aberta isolada dentro da app: a route põe-lhe a sua própria política, mais fechada.
  if (pathname === "/api/page-mirror") return NextResponse.next();

  return applySecurityHeaders(NextResponse.next());
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico).*)",
  ],
};
