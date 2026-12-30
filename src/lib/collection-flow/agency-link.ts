import "server-only";
import { createHash } from "node:crypto";
import { decrypt } from "@/lib/crypto";
import { connectToDatabase } from "@/lib/db";
import { linkOpen, packageMessage, withLink } from "@/lib/collection-flow/agency-core";
import { packageSeal, sealOk } from "@/lib/collection-flow/seal";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { AgencyPackage, type AgencyPackageDoc } from "@/models/AgencyPackage";

/** O pacote do lado de quem o recebe, e o texto que sai para o grupo. Não depende da fila do WhatsApp. */

const FALLBACK_URL = "https://profitpilot-topaz.vercel.app";
export const hashToken = (token: string) => createHash("sha256").update(token).digest("hex");
export const packageLink = (p: Pick<AgencyPackageDoc, "tokenEncrypted">) => `${appPublicBaseUrl() ?? FALLBACK_URL}/entrega/${decrypt(p.tokenEncrypted)}`;

export const sealOf = (p: AgencyPackageDoc) =>
  packageSeal({
    id: String(p._id), buildId: String(p.buildId), title: p.title, url: p.url, countries: p.countries, headlines: p.headlines, descriptions: p.descriptions,
    images: p.images.map((i) => i.url ?? ""), tokenHash: p.tokenHash, expiresAt: p.expiresAt, at: p.approvedAt, by: String(p.approvedBy),
  });

/** O pacote de uma ligação aberta. null se for inventada, anulada, expirada ou se o conteúdo não for o aprovado. */
export async function openPackage(token: string, now = new Date()): Promise<AgencyPackageDoc | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  await connectToDatabase();
  const p = await AgencyPackage.findOne({ tokenHash: hashToken(token) }).lean();
  return p && linkOpen(p, now) && sealOk(sealOf(p), p.seal) ? p : null;
}

/** «Received» e «Campaign live». Repetir não muda a data. */
export async function markPackage(token: string, what: "received" | "live", now = new Date()): Promise<boolean> {
  const p = await openPackage(token, now);
  if (!p) return false;
  await AgencyPackage.updateOne({ _id: p._id, receivedAt: null }, { $set: { receivedAt: now } });
  if (what === "live") await AgencyPackage.updateOne({ _id: p._id, liveAt: null }, { $set: { liveAt: now } });
  return true;
}

/** O texto que a ponte pode levar para o grupo da agência. null = não é um pacote aprovado e aberto, e por isso não sai. */
export async function packageText(row: { kind?: string | null; ref?: string | null; text: string }, now = new Date()): Promise<string | null> {
  if (row.kind !== "agencia" || !/^[a-f0-9]{24}$/.test(row.ref ?? "")) return null;
  const p = await AgencyPackage.findById(row.ref).lean();
  if (!p || !linkOpen(p, now) || !sealOk(sealOf(p), p.seal) || row.text !== packageMessage(p)) return null;
  return withLink(row.text, packageLink(p));
}
