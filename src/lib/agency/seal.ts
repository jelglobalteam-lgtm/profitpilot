import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Selos da Agência, pela mesma razão que os de approval-seal.ts: as rotinas também escrevem na base de dados. Sem selo
 * válido, um modo «Automática», um teto ou uma aprovação que não passou pela app não altera nada no Google.
 */
function hmac(parts: unknown[]): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("Falta ENCRYPTION_KEY: não é possível selar aprovações.");
  return createHmac("sha256", `agencia:${key}`).update(JSON.stringify(parts)).digest("hex");
}

export function sealOk(expected: string, seal: string | null | undefined): boolean {
  const a = Buffer.from(expected);
  const b = Buffer.from(seal ?? "");
  return a.length === b.length && timingSafeEqual(a, b);
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : "");

type Settings = { storeId: unknown; mode: string; state: string; breakeven?: number | null; startBudget: number; campaignCap?: number | null; storeCap?: number | null };
export const settingsSeal = (s: Settings) =>
  hmac(["loja", String(s.storeId), s.mode, s.state, s.breakeven ?? null, s.startBudget, s.campaignCap ?? null, s.storeCap ?? null]);

type Decision = { _id: unknown; storeId: unknown; dateKey: string; campaignId: string; action: string; before?: number | null; after?: number | null; decidedAt?: Date | null };
export const decisionSeal = (d: Decision) =>
  hmac(["decisao", String(d._id), String(d.storeId), d.dateKey, d.campaignId, d.action, d.before ?? null, d.after ?? null, iso(d.decidedAt)]);

type Delivery = {
  _id: unknown; storeId: unknown; name: string; url: string; countries: string[]; headlines: string[]; descriptions: string[];
  publishOn: string; budget?: number | null; fileIds: string[]; approvedAt?: Date | null;
};
/** A marca e o logótipo vêm das definições da loja: se mudarem depois do sim, o selo deixa de bater certo. */
export const deliverySeal = (d: Delivery, brand: { businessName: string; logoUrl: string }) =>
  hmac(["entrega", String(d._id), String(d.storeId), d.name, d.url, [...d.countries], [...d.headlines], [...d.descriptions], d.publishOn, d.budget ?? null, [...d.fileIds], iso(d.approvedAt), brand.businessName, brand.logoUrl]);
