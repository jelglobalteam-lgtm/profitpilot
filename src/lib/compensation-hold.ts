import "server-only";
import { createHash } from "node:crypto";
import { compensationSealOk, type SealedCompensation } from "@/lib/approval-seal";
import { normalizeCompensationKind } from "@/lib/cs-compensation";

type Stored = {
  kind?: unknown;
  percent?: unknown;
  amount?: unknown;
  baseAmount?: unknown;
  confirmedAt?: Date | null;
  approvalSeal?: unknown;
  status?: unknown;
};

const seal = (k: Stored) => (typeof k.approvalSeal === "string" ? k.approvalSeal : "");

/**
 * Aprovações que o Emanuel deu na app a 23/12/2026, antes de haver selos (conferidas em cs_events: a mesma pessoa e a
 * mesma hora). Cada linha é a impressão do caso, do tipo, do valor e da hora: com qualquer deles mudado, deixa de valer.
 */
const APPROVED_BEFORE_SEALS = new Set([
  "901864ece11ae29d52d560983cf6ff496c44bc033861accc8639bade79d0cf30",
  "0c8792b4435349b08031e1a7a3e0015f03197251e3797c1c4e84df1bd7c9f993",
]);

export const approvalPrint = (c: SealedCompensation) =>
  createHash("sha256")
    .update(JSON.stringify([c.caseId, c.kind, c.percent, c.amount, c.baseAmount ?? null, c.confirmedAt ? new Date(c.confirmedAt).toISOString() : ""]))
    .digest("hex");

/** O que está gravado é o que o Emanuel confirmou na app? */
export function storedCompensationSealed(caseId: string, k: Stored, before: ReadonlySet<string> = APPROVED_BEFORE_SEALS): boolean {
  const c: SealedCompensation = {
    caseId,
    // "reembolso" (nome que as rotinas também escrevem) sela-se como reembolso_parcial.
    kind: normalizeCompensationKind(String(k.kind)) ?? String(k.kind),
    percent: Number(k.percent),
    amount: Number(k.amount),
    baseAmount: typeof k.baseAmount === "number" ? k.baseAmount : null,
    confirmedAt: k.confirmedAt instanceof Date ? k.confirmedAt : null,
  };
  return seal(k) ? compensationSealOk(c, seal(k)) : before.has(approvalPrint(c));
}

/**
 * Porque é que uma compensação confirmada não se executa sem o Emanuel, ou null. Sem isto o caso parecia aprovado
 * e a caminho, e ninguém lhe dizia que esperava por ele (#1384 e #1412, 23/12/2026).
 */
export function compensationHold(caseId: string, k: Stored | null | undefined): string | null {
  if (!k || k.status !== "confirmada" || storedCompensationSealed(caseId, k)) return null;
  if (!seal(k)) return "Está marcada como aprovada, mas a app não tem a sua aprovação deste valor.";
  return "A compensação mudou depois de a ter aprovado.";
}
