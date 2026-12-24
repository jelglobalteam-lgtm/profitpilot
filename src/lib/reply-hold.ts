import "server-only";
import { replySealOk } from "@/lib/approval-seal";
import { WAIT_FOR_MONEY } from "@/lib/cs-compensation";

type Stored = {
  _id: unknown;
  status?: unknown;
  decision?: unknown;
  decidedAt?: Date | null;
  proposedReply?: unknown;
  customerEmail?: unknown;
  store?: unknown;
  moneyChoice?: unknown;
  compensation?: unknown;
  replySeal?: unknown;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** O texto, o cliente e a loja gravados são os que o Emanuel aprovou na app? */
export function storedReplySealed(d: Stored): boolean {
  return replySealOk(
    { caseId: String(d._id), reply: str(d.proposedReply), customerEmail: str(d.customerEmail), store: str(d.store), moneyChoice: str(d.moneyChoice), decidedAt: d.decidedAt instanceof Date ? d.decidedAt : null },
    str(d.replySeal),
  );
}

/** Porque é que um email marcado como aprovado não sai sem o Emanuel, ou null. */
export function replyHold(d: Stored): string | null {
  const approved = d.decision === "aprovado" || d.decision === "aprovado_com_edicao";
  if (!approved || !["para_aprovar", "reembolso"].includes(str(d.status))) return null;
  if (storedReplySealed(d)) {
    return str(d.moneyChoice) === WAIT_FOR_MONEY && !d.compensation ? "O email esperava por uma devolução que já não está no caso. Não sai: aprove outra vez." : null;
  }
  return str(d.replySeal)
    ? "O texto, o email do cliente, a loja ou a escolha do envio mudaram depois de aprovar. O email não sai: aprove outra vez."
    : "A aprovação deste email não foi feita na app. O email não sai: aprove outra vez.";
}
