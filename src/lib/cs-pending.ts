import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { toMiaView } from "@/lib/cs-data";
import { planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";
import { heldIn, loadAsked, type AskedState } from "@/lib/mia-asked";
import { loadMiaAsks } from "@/lib/mia-asks-read";
import { heldCases, QUESTION_FIELDS } from "@/lib/mia-review";
import { CsCase } from "@/models/CsCase";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { loadCosts } from "@/lib/cogs-points";
import { loadQuotes } from "@/lib/cs-quote-data";
import { loadInvoices } from "@/lib/cs-invoice-data";
import { loadCogsChanges } from "@/lib/cs-cogs-data";
import { backupIsStale, ownsBackups } from "@/lib/db-backup/service";
import { compensationHold } from "@/lib/compensation-hold";
import { openPromise, promiseQuery, promiseTimeline, type PromiseCase } from "@/lib/cs-promise";
import { pendingDecisions, type PendingBoardData, type PendingItem } from "@/lib/cs-pending-items";

export type { PendingBoardData, PendingItem };

const DAY = 86_400_000;

/** Intervalo a exportar do WhatsApp: do dia da última mensagem lida até hoje (o dia repetido é ignorado na leitura). */
export function miaExportRange(coveredUntil: Date | null, now = new Date()) {
  if (!coveredUntil) return null;
  const f = (d: Date) => d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
  return { from: f(coveredUntil), to: f(now), staleDays: Math.floor((now.getTime() - coveredUntil.getTime()) / DAY) };
}

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Só o que precisa de uma decisão do Emanuel (quadro "Para decidir", em todas as páginas), com os primeiros
 * casos de cada linha. O resto (cotações, preços a esclarecer, faturas por importar) só aparece na explicação.
 */
export async function loadCsPending(
  user: Pick<CurrentUser, "id" | "workspaceId" | "storeAccess">,
  /** Leituras que quem chama já está a fazer, de todas as lojas. */
  reads: { quotes?: ReturnType<typeof loadQuotes>; cogs?: ReturnType<typeof loadCogsChanges>; invoices?: ReturnType<typeof loadInvoices>; asked?: Promise<AskedState>; asks?: ReturnType<typeof loadMiaAsks> } = {},
): Promise<PendingBoardData> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const now = new Date();
  // As cotações e as mudanças de custo partem do mesmo histórico: lê-se uma vez.
  const costs = reads.quotes && reads.cogs ? undefined : loadCosts(user);
  const askedRead = reads.asked ?? loadAsked(wid, now);
  const [cases, waiting, confirmed, promised, miaAsks, outbox, quotes, cogs, invoices, backup, held, bridge] = await Promise.all([
    // Os que ele escalou também contam: continuam em «Pendentes de si» até os decidir (30/12/2026).
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["para_aprovar", "escalar", "reembolso"] }, $or: [{ decision: null, proposedReply: { $not: /^\s*\[Sem resposta proposta/i } }, { status: "escalar", decision: "escalado" }] })
      .select(QUESTION_FIELDS)
      .lean<({ orderNumber?: string; decisionQuestion?: string; updatedAt?: Date } & Parameters<typeof heldCases>[1][number])[]>(),
    // As mesmas perguntas que «Prazos e alertas» mostra em «Precisa de si» (computeCsAlerts).
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["a_aguardar_cliente", "a_aguardar_fornecedor"] }, decisionQuestion: /\S/ })
      .select("orderNumber decisionQuestion updatedAt")
      .lean<{ _id: mongoose.Types.ObjectId; orderNumber?: string; decisionQuestion?: string; updatedAt?: Date }[]>(),
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["para_aprovar", "reembolso"] }, decision: { $in: ["aprovado", "aprovado_com_edicao"] }, "compensation.status": "confirmada" })
      .select("orderNumber decidedAt compensation")
      .lean<{ _id: mongoose.Types.ObjectId; orderNumber?: string; decidedAt?: Date; compensation?: { amount: number; status: string; confirmedAt?: Date | null } }[]>(),
    CsCase.aggregate<PromiseCase & { _id: mongoose.Types.ObjectId; orderNumber?: string; customerName?: string }>([
      { $match: { ...promiseQuery(now), workspaceId: wid } },
      { $set: { timeline: promiseTimeline } },
      { $project: { orderNumber: 1, customerName: 1, decision: 1, status: 1, proposedReply: 1, promiseClosed: 1, "timeline.at": 1, "timeline.role": 1, "timeline.summary": 1, "timeline.text": 1, "timeline.emailOriginal": 1 } },
    ]),
    // A mesma leitura da página WhatsApp, para o número da linha ser o da lista que ela abre.
    reads.asks ?? loadMiaAsks(user.workspaceId),
    WhatsAppOutbox.find({ workspaceId: wid, status: { $nin: ["enviada", "cancelada"] } })
      .select("status chatJid miaMessageIds reason textPt text createdAt")
      .lean<{ _id: mongoose.Types.ObjectId; status: string; chatJid: string; miaMessageIds?: mongoose.Types.ObjectId[]; reason?: string; textPt?: string; text?: string; createdAt?: Date }[]>(),
    reads.quotes ?? loadQuotes(user, null, costs),
    reads.cogs ?? loadCogsChanges(user, null, costs),
    reads.invoices ?? loadInvoices(user.workspaceId),
    backupIsStale(),
    askedRead.then(heldIn),
    WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("primeflowChatJid").lean(),
  ]);
  // O que a Mia escreveu depois confere-se primeiro (Emanuel, 30/12/2026).
  const toCheck = await heldCases(wid, cases, askedRead);
  const staleBackup = backup.stale && (await ownsBackups(user)) ? { at: backup.since } : null;
  const queued = queuedMiaIds(outbox.map((o) => ({ status: o.status, miaMessageIds: (o.miaMessageIds ?? []).map(String) })));
  const plan = planMiaBatch(miaAsks.map(toMiaView), now.getTime(), queued);
  const miaRefs = new Map(miaAsks.map((d) => [String(d._id), (d as { orderNumber?: string }).orderNumber ?? ""]));
  return pendingDecisions({
    staleBackup,
    casesToCheck: toCheck.size,
    cases: cases.filter((c) => !toCheck.has(String(c._id))).map((c) => ({ id: String(c._id), ref: c.orderNumber || "Caso", question: c.decisionQuestion ?? "", at: iso(c.updatedAt) })),
    waitingQuestions: waiting.map((c) => ({ id: String(c._id), ref: c.orderNumber || "Caso", question: c.decisionQuestion ?? "", at: iso(c.updatedAt) })),
    heldCompensations: confirmed.flatMap((c) => {
      const reason = compensationHold(String(c._id), c.compensation);
      return reason ? [{ id: String(c._id), ref: c.orderNumber || "Caso", amount: c.compensation!.amount, reason, at: iso(c.decidedAt) }] : [];
    }),
    lateNews: promised.flatMap((c) => {
      const p = openPromise(c, now);
      return p?.state === "escalada" ? [{ id: String(c._id), ref: c.orderNumber || "Caso", text: `${c.customerName || "Cliente"}: prometemos notícias e ainda não escrevemos.`, at: iso(p.at) }] : [];
    }),
    miaDrafts: [...plan.fresh, ...plan.reminders].map((m) => ({ id: m.id, ref: miaRefs.get(m.id) ?? "", text: m.textPt || m.textEn, at: m.createdAt })),
    held,
    outbox: outbox.map((o) => ({
      id: String(o._id),
      primeflow: Boolean(bridge?.primeflowChatJid) && o.chatJid === bridge?.primeflowChatJid,
      status: o.status,
      miaMessageIds: (o.miaMessageIds ?? []).map(String),
      reason: o.reason ?? "",
      text: o.textPt || o.text || "",
      at: iso(o.createdAt),
    })),
    counterOffers: quotes.filter((q) => q.status === "a_negociar").map((q) => ({ title: q.title, at: q.rounds.at(-1)?.repliedAt ?? null })),
    // Pedidos à Mia já em conversa com ela (ou a caminho) não são pendentes do Emanuel; só os por aprovar.
    invoiceMessages: invoices.issues.filter((i) => !i.mia || i.mia.state === "por_aprovar").map((i) => i.message),
    quotesToRequest: quotes.filter((q) => q.status === "por_pedir").length,
    priceIncreases: cogs.filter((c) => c.alert).length,
    pricesToConfirm: quotes.filter((q) => q.status === "por_confirmar").length,
  });
}
