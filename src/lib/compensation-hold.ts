import "server-only";
import { compensationSealOk, type SealedCompensation } from "@/lib/approval-seal";
import { SETTLE_MS } from "@/lib/compensation-pay-core";
import { repliesAsPaid } from "@/lib/cost-guard-core";
import { normalizeCompensationKind } from "@/lib/cs-compensation";

type Stored = {
  kind?: unknown;
  percent?: unknown;
  amount?: unknown;
  baseAmount?: unknown;
  confirmedAt?: Date | null;
  approvalSeal?: unknown;
  status?: unknown;
  startedAt?: Date | null;
  error?: unknown;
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

const DAY = 86_400_000;
const at = (d: unknown) => (d instanceof Date ? d.getTime() : NaN);

/**
 * O que falta ao Emanuel fazer nesta compensação, ou null. Uma oferta por aceitar («proposta») não espera por ele: só
 * quando já aprovou um email que dá o dinheiro como devolvido.
 */
export function compensationNeeds(
  c: { id: string; status?: unknown; decision?: unknown; proposedReply?: unknown; compensation?: Stored | null },
  now: Date,
): string | null {
  const k = c.compensation;
  if (!k) return null;
  const error = typeof k.error === "string" ? k.error.trim() : "";
  if (k.status === "falhada") return c.status === "resolvido" ? null : `Não foi feita: ${error || "ver a cronologia"}`;
  if (k.status === "em_execucao") {
    return now.getTime() - at(k.startedAt) < SETTLE_MS ? null : error || "A tentativa parou a meio e não se sabe se ficou feita. Nada se repete.";
  }
  if (k.status === "confirmada") {
    const hold = compensationHold(c.id, k);
    if (hold) return hold;
    if (error) return error;
    return now.getTime() - at(k.confirmedAt) > DAY ? "Confirmada há mais de um dia e ainda por fazer." : null;
  }
  const approved = c.decision === "aprovado" || c.decision === "aprovado_com_edicao";
  if (k.status === "proposta" && approved && (c.status === "para_aprovar" || c.status === "reembolso") && repliesAsPaid(String(c.proposedReply ?? ""))) {
    return "O email que aprovou dá a devolução como feita, ou não deixa claro que é uma proposta. Só sai depois de a fazer, ou de corrigir o texto.";
  }
  return null;
}
