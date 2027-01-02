import type { CsCaseView, CsDecision } from "@/lib/cs-types";
import { normalizeCompensationKind } from "@/lib/cs-compensation";
import { ptAfterEdit } from "@/lib/cs-reply-edit";

/**
 * Depois de uma decisão gravada, o ecrã mostra-a logo, sem esperar que a página inteira volte a ser lida (30/12/2026:
 * o botão ficava parado vários segundos e parecia que não tinha feito nada). Só se usa depois de o servidor confirmar.
 */

export type DecisionInput = { decision: CsDecision; note?: string; editedReply?: string; confirmCompensation?: boolean; negotiatedCompensation?: boolean };

/** O mesmo que beforeEscalation guarda no servidor. */
const rejectedBefore = (c: CsCaseView) =>
  c.decision === "rejeitado" ? { at: c.decidedAt ?? null, note: c.managerNote } : c.decision === "escalado" ? (c.escalated?.rejected ?? null) : null;

/** O caso como o servidor o deixou (o mesmo que decideCsCaseAction grava). */
export function afterDecision(c: CsCaseView, d: DecisionInput, now = new Date()): CsCaseView {
  const at = now.toISOString();
  const view: CsCaseView = { ...c, decision: d.decision, decidedAt: at, managerNote: d.note ?? "", escalated: c.escalated ? { ...c.escalated, undecided: false } : c.escalated };
  if (d.decision === "escalado") return { ...view, status: "escalar", escalated: { at, note: d.note ?? "", undecided: true, rejected: rejectedBefore(c) } };
  if (d.decision === "nao_responder") return { ...view, status: "resolvido", emailFiledAt: null, escalated: null };
  if (d.decision === "rejeitado") return { ...view, status: "para_aprovar" };
  view.status = c.status === "reembolso" ? "reembolso" : "para_aprovar";
  if (d.decision === "aprovado_com_edicao" && d.editedReply) {
    view.proposedReply = d.editedReply;
    view.proposedReplyPt = ptAfterEdit(c.proposedReplyPt, c.proposedReply, d.editedReply);
  }
  const comp = c.compensation;
  if (d.confirmCompensation && comp && (comp.status === "proposta" || comp.hold)) {
    view.compensation = {
      ...comp,
      kind: normalizeCompensationKind(comp.kind) ?? comp.kind,
      status: "confirmada",
      hold: null,
      negotiatedAt: d.negotiatedCompensation ? at : comp.negotiatedAt,
    };
  }
  return view;
}

/** Uma decisão desta página: `at` é a hora a que o servidor a gravou. */
export type LocalDecision = { at: string; view: CsCaseView };

/**
 * A decisão vale até a página trazer uma leitura do caso feita depois dela (gravar muda sempre o updatedAt); daí em diante
 * manda o servidor. Uma leitura começada antes e chegada depois não a apaga, mesmo que o caso tenha mudado entretanto.
 */
export function withDecisions(cases: CsCaseView[], local: ReadonlyMap<string, LocalDecision>): { cases: CsCaseView[]; active: Set<string> } {
  const active = new Set<string>();
  if (!local.size) return { cases, active };
  const out = cases.map((c) => {
    const l = local.get(c.id);
    if (!l || c.updatedAt >= l.at) return c;
    active.add(c.id);
    return l.view;
  });
  return { cases: out, active };
}

/** O que se diz logo a seguir a gravar. */
export const DECISION_DONE: Record<CsDecision, string> = {
  aprovado: "Aprovado. O email segue na próxima ronda de envios; não precisa de fazer mais nada.",
  aprovado_com_edicao: "Aprovado com a sua edição. O email segue na próxima ronda de envios; não precisa de fazer mais nada.",
  rejeitado: "Rejeitado. A rotina vai escrever outra resposta com a sua nota.",
  escalado: "Escalado. Está em «Escalados» e a rotina vai tratar a sua nota.",
  nao_responder: "Gravado. Nada é enviado a este cliente.",
};
