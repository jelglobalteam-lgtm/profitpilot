import "server-only";
import { replySealOk } from "@/lib/approval-seal";

type Stored = {
  _id: unknown;
  status?: unknown;
  decision?: unknown;
  decidedAt?: Date | null;
  proposedReply?: unknown;
  customerEmail?: unknown;
  store?: unknown;
  onlyOffer?: unknown;
  replySeal?: unknown;
};

const str = (v: unknown) => (typeof v === "string" ? v : "");

/** O texto, o cliente e a loja gravados são os que o Emanuel aprovou na app? */
export function storedReplySealed(d: Stored): boolean {
  return replySealOk(
    { caseId: String(d._id), reply: str(d.proposedReply), customerEmail: str(d.customerEmail), store: str(d.store), onlyOffer: d.onlyOffer === true, decidedAt: d.decidedAt instanceof Date ? d.decidedAt : null },
    str(d.replySeal),
  );
}

/** Porque é que um email marcado como aprovado não sai sem o Emanuel, ou null. */
export function replyHold(d: Stored): string | null {
  const approved = d.decision === "aprovado" || d.decision === "aprovado_com_edicao";
  if (!approved || !["para_aprovar", "reembolso"].includes(str(d.status)) || storedReplySealed(d)) return null;
  return str(d.replySeal)
    ? "O texto, o email do cliente ou a loja mudaram depois de aprovar. O email não sai: aprove outra vez."
    : "A aprovação deste email não foi feita na app. O email não sai: aprove outra vez.";
}
