import "server-only";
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

/** O que está gravado é o que o Emanuel confirmou na app? */
export function storedCompensationSealed(caseId: string, k: Stored): boolean {
  const c: SealedCompensation = {
    caseId,
    // "reembolso" (nome que as rotinas também escrevem) sela-se como reembolso_parcial.
    kind: normalizeCompensationKind(String(k.kind)) ?? String(k.kind),
    percent: Number(k.percent),
    amount: Number(k.amount),
    baseAmount: typeof k.baseAmount === "number" ? k.baseAmount : null,
    confirmedAt: k.confirmedAt instanceof Date ? k.confirmedAt : null,
  };
  return compensationSealOk(c, seal(k));
}

/**
 * Porque é que uma compensação confirmada não se executa sem o Emanuel, ou null. Sem isto o caso parecia aprovado
 * e a caminho, e ninguém lhe dizia que esperava por ele (#1001 e #1002, 23/12/2026).
 */
export function compensationHold(caseId: string, k: Stored | null | undefined): string | null {
  if (!k || k.status !== "confirmada" || storedCompensationSealed(caseId, k)) return null;
  if (!seal(k)) return "Está marcada como aprovada, mas a app não tem a sua aprovação deste valor.";
  return "A compensação mudou depois de a ter aprovado.";
}
