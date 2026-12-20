import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { CsCase } from "@/models/CsCase";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { loadQuotes } from "@/lib/cs-quote-data";
import { loadInvoices } from "@/lib/cs-invoice-data";
import { pendingDecisions, type PendingItem } from "@/lib/cs-pending-items";

export type { PendingItem };

const DAY = 86_400_000;

/** Intervalo a exportar do WhatsApp: do dia da última mensagem lida até hoje (o dia repetido é ignorado na leitura). */
export function miaExportRange(coveredUntil: Date | null, now = new Date()) {
  if (!coveredUntil) return null;
  const f = (d: Date) => d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
  return { from: f(coveredUntil), to: f(now), staleDays: Math.floor((now.getTime() - coveredUntil.getTime()) / DAY) };
}

/**
 * Só o que precisa de uma decisão do Emanuel (quadro "Para decidir", em todas as páginas).
 * O resto (cotações por pedir, preços a esclarecer, faturas por importar, envios, alterações) é das rotinas
 * e continua nos separadores do Atendimento.
 */
export async function loadCsPending(user: Pick<CurrentUser, "workspaceId" | "storeAccess">): Promise<PendingItem[]> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const [cases, miaDrafts, outbox, quotes, invoices] = await Promise.all([
    CsCase.countDocuments({ workspaceId: wid, deletedAt: null, status: { $in: ["para_aprovar", "escalar", "reembolso"] }, decision: null, proposedReply: { $not: /^\s*\[Sem resposta proposta/i } }),
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, direction: "pergunta", status: "rascunho" }).select("_id").lean<{ _id: mongoose.Types.ObjectId }[]>(),
    WhatsAppOutbox.find({ workspaceId: wid, status: { $nin: ["enviada", "cancelada"] } }).select("status miaMessageIds").lean<{ status: string; miaMessageIds?: mongoose.Types.ObjectId[] }[]>(),
    loadQuotes(user),
    loadInvoices(user.workspaceId),
  ]);
  return pendingDecisions({
    cases,
    miaDraftIds: miaDrafts.map((d) => String(d._id)),
    outbox: outbox.map((o) => ({ status: o.status, miaMessageIds: (o.miaMessageIds ?? []).map(String) })),
    counterOffers: quotes.filter((q) => q.status === "a_negociar").length,
    invoiceMessages: invoices.issues.map((i) => i.message),
  });
}
