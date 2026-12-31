import "server-only";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";

/**
 * Selos das aprovações de coleções, pela mesma razão que os de approval-seal.ts: os agentes e as rotinas também escrevem
 * na base de dados. Uma aprovação que não passou pela app, ou um conteúdo mudado depois do sim, não segue.
 */
function hmac(parts: unknown[]): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("Falta ENCRYPTION_KEY: não é possível selar aprovações.");
  return createHmac("sha256", `colecoes:${key}`).update(JSON.stringify(parts)).digest("hex");
}

export function sealOk(expected: string, seal: string | null | undefined): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(seal ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : "");

export type SealedSuggestion = { id: string; storeId: string; storeLink: string; fileId: string; mode: string; at: Date | null | undefined; by: string };
export const suggestionSeal = (s: SealedSuggestion) => hmac(["sugestao", s.id, s.storeId, s.storeLink, s.fileId, s.mode, iso(s.at), s.by]);

/** Sim final: `digest` é o resumo de tudo o que foi lido na Shopify nesse momento. */
export type SealedPublication = { id: string; digest: string; at: Date | null | undefined; by: string };
export const publicationSeal = (p: SealedPublication) => hmac(["publicacao", p.id, p.digest, iso(p.at), p.by]);
export const contentDigest = (key: string) => createHash("sha256").update(key).digest("hex");

/** Pacote para a agência: tudo o que ela vai ver, e a ligação. */
export type SealedPackage = {
  id: string; buildId: string; title: string; url: string; countries: string[]; headlines: string[]; descriptions: string[]; images: string[]; tokenHash: string; expiresAt: Date; at: Date | null | undefined; by: string;
};
export const packageSeal = (p: SealedPackage) => hmac(["pacote", p.id, p.buildId, p.title, p.url, p.countries, p.headlines, p.descriptions, p.images, p.tokenHash, iso(p.expiresAt), iso(p.at), p.by]);

/** Custo aceite de uma peça. */
export type SealedCost = { id: string; costEur: number; at: Date | null | undefined; by: string };
export const pieceSeal = (p: SealedCost) => hmac(["custo", p.id, p.costEur, iso(p.at), p.by]);
