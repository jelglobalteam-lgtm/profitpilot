import { createPublicKey, verify, type JsonWebKey } from "node:crypto";

/**
 * Verificação de tokens OIDC do GitHub Actions (JWT RS256).
 * Serve para a ponte do WhatsApp provar que corre neste repositório, neste
 * ficheiro de workflow e no ramo main, sem segredos partilhados.
 * O núcleo é puro (as chaves públicas chegam por parâmetro) para se poder testar.
 */

export const GITHUB_OIDC_ISSUER = "https://token.actions.githubusercontent.com";
export const GITHUB_OIDC_JWKS_URL = `${GITHUB_OIDC_ISSUER}/.well-known/jwks`;

export type GithubOidcExpect = {
  audience: string;
  /** "dono/repositório" */
  repository: string;
  repositoryId: string;
  repositoryOwnerId: string;
  /** Caminho do workflow dentro do repositório, ex. ".github/workflows/x.yml". */
  workflowPath: string;
  ref: string;
  events: string[];
};

export type GithubOidcClaims = Record<string, unknown> & {
  repository?: string;
  ref?: string;
  event_name?: string;
  run_id?: string;
};

type Jwk = JsonWebKey & { kid?: string };

const b64url = (s: string) => Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64");

export function verifyGithubOidc(
  token: string,
  keys: Jwk[],
  expect: GithubOidcExpect,
  nowSec = Math.floor(Date.now() / 1000),
): { ok: true; claims: GithubOidcClaims } | { ok: false; reason: string } {
  const parts = token.split(".");
  if (parts.length !== 3) return { ok: false, reason: "formato" };
  let header: { alg?: string; kid?: string };
  let claims: GithubOidcClaims;
  try {
    header = JSON.parse(b64url(parts[0]).toString("utf8"));
    claims = JSON.parse(b64url(parts[1]).toString("utf8"));
  } catch {
    return { ok: false, reason: "formato" };
  }
  if (header.alg !== "RS256") return { ok: false, reason: "algoritmo" };
  const jwk = keys.find((k) => k.kid === header.kid);
  if (!jwk) return { ok: false, reason: "chave" };
  let valid = false;
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    valid = verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, b64url(parts[2]));
  } catch {
    valid = false;
  }
  if (!valid) return { ok: false, reason: "assinatura" };

  const aud = claims.aud;
  const audOk = Array.isArray(aud) ? aud.includes(expect.audience) : aud === expect.audience;
  const exp = Number(claims.exp);
  const nbf = claims.nbf == null ? 0 : Number(claims.nbf);
  const workflowRef = `${expect.repository}/${expect.workflowPath}@${expect.ref}`;
  const checks: [boolean, string][] = [
    [claims.iss === GITHUB_OIDC_ISSUER, "emissor"],
    [audOk, "audiência"],
    [Number.isFinite(exp) && exp > nowSec - 30, "expirado"],
    [nbf <= nowSec + 30, "ainda não válido"],
    [claims.repository === expect.repository, "repositório"],
    [String(claims.repository_id) === expect.repositoryId, "id do repositório"],
    [String(claims.repository_owner_id) === expect.repositoryOwnerId, "dono"],
    [claims.ref === expect.ref, "ramo"],
    [claims.workflow_ref === workflowRef, "workflow"],
    [expect.events.includes(String(claims.event_name)), "evento"],
  ];
  const failed = checks.find(([ok]) => !ok);
  if (failed) return { ok: false, reason: failed[1] };
  return { ok: true, claims };
}

let cache: { at: number; keys: Jwk[] } | null = null;

/** Chaves públicas do GitHub, guardadas 1 hora; volta a pedir se o kid não existir. */
export async function githubOidcKeys(kid?: string): Promise<Jwk[]> {
  const fresh = cache && Date.now() - cache.at < 3_600_000;
  if (fresh && (!kid || cache!.keys.some((k) => k.kid === kid))) return cache!.keys;
  const r = await fetch(GITHUB_OIDC_JWKS_URL, { cache: "no-store" });
  if (!r.ok) throw new Error(`JWKS do GitHub indisponível (${r.status}).`);
  const body = (await r.json()) as { keys?: Jwk[] };
  cache = { at: Date.now(), keys: body.keys ?? [] };
  return cache.keys;
}

export function jwtKid(token: string): string | undefined {
  try {
    return JSON.parse(b64url(token.split(".")[0] ?? "").toString("utf8")).kid;
  } catch {
    return undefined;
  }
}
