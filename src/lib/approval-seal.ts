import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

/**
 * Selo de uma aprovação: prova que foi a app a aprovar este texto e este valor. As rotinas também escrevem na base de
 * dados; sem o selo, uma mensagem marcada «aprovada» ou um valor mudado depois do sim não segue. A chave só existe na app.
 */
function hmac(parts: unknown[]): string {
  const key = process.env.ENCRYPTION_KEY;
  if (!key) throw new Error("Falta ENCRYPTION_KEY: não é possível selar aprovações.");
  return createHmac("sha256", `aprovacao:${key}`).update(JSON.stringify(parts)).digest("hex");
}

function same(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : "");

export type SealedMessage = { id: string; chatJid: string; text: string; textPt?: string | null; maxEur?: number | null; approvedAt: Date | null | undefined };
export const sealMessage = (m: SealedMessage) => hmac(["mensagem", m.id, m.chatJid, m.text, m.textPt ?? "", m.maxEur ?? null, iso(m.approvedAt)]);
export const messageSealOk = (m: SealedMessage, seal: string | null | undefined) => same(sealMessage(m), seal ?? "");

/** Custo autorizado na app com o pagamento do cliente: se o texto ou o valor mudarem, não se volta a aprovar. */
export type SealedAppCost = { id: string; authId: string; text: string; textPt?: string | null; maxEur: number | null | undefined };
export const sealAppCost = (c: SealedAppCost) => hmac(["custo", c.id, c.authId, c.text, c.textPt ?? "", c.maxEur ?? null]);
export const appCostSealOk = (c: SealedAppCost, seal: string | null | undefined) => same(sealAppCost(c), seal ?? "");

export type SealedCompensation = { caseId: string; kind: string; percent: number; amount: number; baseAmount?: number | null; confirmedAt: Date | null | undefined };
export const sealCompensation = (c: SealedCompensation) => hmac(["compensacao", c.caseId, c.kind, c.percent, c.amount, c.baseAmount ?? null, iso(c.confirmedAt)]);
export const compensationSealOk = (c: SealedCompensation, seal: string | null | undefined) => same(sealCompensation(c), seal ?? "");

export type SealedPromise = { caseId: string; reply: string; maxEur: number; at: Date | null | undefined };
export const sealPromise = (p: SealedPromise) => hmac(["promessa", p.caseId, p.reply.trim(), p.maxEur, iso(p.at)]);
export const promiseSealOk = (p: SealedPromise, seal: string | null | undefined) => same(sealPromise(p), seal ?? "");

export type SealedEmail = { id: string; storeId: string; subject: string; text: string; customerIds: string[]; decidedAt: Date | null | undefined };
export const sealEmail = (e: SealedEmail) => hmac(["email", e.id, e.storeId, e.subject, e.text, [...e.customerIds].sort(), iso(e.decidedAt)]);
export const emailSealOk = (e: SealedEmail, seal: string | null | undefined) => same(sealEmail(e), seal ?? "");
