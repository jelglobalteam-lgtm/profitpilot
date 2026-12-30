import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { toMiaView } from "@/lib/cs-data";
import { MIA_ASKS, planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";
import { heldIn, loadAsked, type AskedState } from "@/lib/mia-asked";
import { heldCases, QUESTION_FIELDS } from "@/lib/mia-review";
import { CsCase } from "@/models/CsCase";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { loadQuotes } from "@/lib/cs-quote-data";
import { loadInvoices } from "@/lib/cs-invoice-data";
import { loadCogsChanges } from "@/lib/cs-cogs-data";
import { backupIsStale, ownsBackups } from "@/lib/db-backup/service";
import { compensationHold } from "@/lib/compensation-hold";
import { openPromise, promiseQuery, type PromiseCase } from "@/lib/cs-promise";
import { heldByLaura, lauraOf, type LauraAsk } from "@/lib/cs-laura";
import { pendingDecisions, type PendingBoardData, type PendingItem } from "@/lib/cs-pending-items";

export type { PendingBoardData, PendingItem };

const DAY = 86_400_000;

/** Intervalo a exportar do WhatsApp: do dia da última mensagem lida até hoje (o dia repetido é ignorado na leitura). */
export function miaExportRange(coveredUntil: Date | null, now = new Date()) {
  if (!coveredUntil) return null;
  const f = (d: Date) => d.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });
  return { from: f(coveredUntil), to: f(now), staleDays: Math.floor((now.getTime() - coveredUntil.getTime()) / DAY) };
}

const WAITS_LAURA = /^\s*À ESPERA DA LAURA/i;
type LauraRow = { _id: mongoose.Types.ObjectId; orderNumber?: string; status?: string; decision?: string | null; proposedReply?: string; decisionQuestion?: string; updatedAt?: Date; lauraAsk?: LauraAsk; timeline?: { at?: Date | null; summary?: string; text?: string }[] };
const withLaura = (c: LauraRow) => {
  const laura = lauraOf({ ...c, status: c.status ?? "" });
  return { id: String(c._id), ref: c.orderNumber || "Caso", laura, held: heldByLaura({ status: c.status ?? "", decision: c.decision, proposedReply: c.proposedReply ?? "", decisionQuestion: c.decisionQuestion, laura }) };
};

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/**
 * Só o que precisa de uma decisão do Emanuel (quadro "Para decidir", em todas as páginas), com os primeiros
 * casos de cada linha. O resto (cotações, preços a esclarecer, faturas por importar) só aparece na explicação.
 */
export async function loadCsPending(
  user: Pick<CurrentUser, "id" | "workspaceId" | "storeAccess">,
  /** Leituras que quem chama já está a fazer, de todas as lojas. */
  reads: { quotes?: ReturnType<typeof loadQuotes>; cogs?: ReturnType<typeof loadCogsChanges>; invoices?: ReturnType<typeof loadInvoices>; asked?: Promise<AskedState> } = {},
): Promise<PendingBoardData> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const now = new Date();
  const askedRead = reads.asked ?? loadAsked(wid, now);
  const [cases, waiting, confirmed, promised, miaAsks, outbox, quotes, cogs, invoices, backup, held, bridge] = await Promise.all([
    // Os que ele escalou também contam: continuam em «Pendentes de si» até os decidir (30/12/2026).
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["para_aprovar", "escalar", "reembolso"] }, $or: [{ decision: null, proposedReply: { $not: /^\s*\[Sem resposta proposta/i } }, { status: "escalar", decision: "escalado" }] })
      .select(QUESTION_FIELDS)
      .lean<({ orderNumber?: string; decisionQuestion?: string; updatedAt?: Date } & Parameters<typeof heldCases>[1][number])[]>(),
    // As mesmas perguntas que «Prazos e alertas» mostra em «Precisa de si» (computeCsAlerts).
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["a_aguardar_cliente", "a_aguardar_fornecedor", "respondido"] }, $or: [{ decisionQuestion: /\S/ }, { "timeline.summary": WAITS_LAURA }, { "timeline.text": WAITS_LAURA }] })
      .select("orderNumber status decision proposedReply decisionQuestion updatedAt lauraAsk timeline.at timeline.summary timeline.text")
      .lean<LauraRow[]>(),
    CsCase.find({ workspaceId: wid, deletedAt: null, status: { $in: ["para_aprovar", "reembolso"] }, decision: { $in: ["aprovado", "aprovado_com_edicao"] }, "compensation.status": "confirmada" })
      .select("orderNumber decidedAt compensation")
      .lean<{ _id: mongoose.Types.ObjectId; orderNumber?: string; decidedAt?: Date; compensation?: { amount: number; status: string; confirmedAt?: Date | null } }[]>(),
    CsCase.find({ ...promiseQuery(now), workspaceId: wid })
      .select("orderNumber customerName decision status proposedReply promiseClosed timeline.at timeline.role timeline.summary timeline.text timeline.emailOriginal")
      .lean<(PromiseCase & { _id: mongoose.Types.ObjectId; orderNumber?: string; customerName?: string })[]>(),
    // A mesma leitura da página WhatsApp, para o número da linha ser o da lista que ela abre.
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, ...MIA_ASKS })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean<CsMiaMessageDoc[]>(),
    WhatsAppOutbox.find({ workspaceId: wid, status: { $nin: ["enviada", "cancelada"] } })
      .select("status chatJid miaMessageIds reason textPt text createdAt")
      .lean<{ _id: mongoose.Types.ObjectId; status: string; chatJid: string; miaMessageIds?: mongoose.Types.ObjectId[]; reason?: string; textPt?: string; text?: string; createdAt?: Date }[]>(),
    reads.quotes ?? loadQuotes(user),
    reads.cogs ?? loadCogsChanges(user),
    reads.invoices ?? loadInvoices(user.workspaceId),
    backupIsStale(),
    askedRead.then(heldIn),
    WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("primeflowChatJid").lean(),
  ]);
  // O que a Mia escreveu depois confere-se primeiro (Emanuel, 30/12/2026).
  const toCheck = await heldCases(wid, cases, askedRead);
  const asksOfLaura = [...cases, ...waiting].map((c) => withLaura(c as LauraRow)).filter((c) => c.laura?.waiting);
  const onlyLaura = new Set(asksOfLaura.filter((c) => c.held).map((c) => c.id));
  const staleBackup = backup.stale && (await ownsBackups(user)) ? { at: backup.since } : null;
  const queued = queuedMiaIds(outbox.map((o) => ({ status: o.status, miaMessageIds: (o.miaMessageIds ?? []).map(String) })));
  const plan = planMiaBatch(miaAsks.map(toMiaView), now.getTime(), queued);
  const miaRefs = new Map(miaAsks.map((d) => [String(d._id), (d as { orderNumber?: string }).orderNumber ?? ""]));
  return pendingDecisions({
    staleBackup,
    casesToCheck: toCheck.size,
    lauraAsks: asksOfLaura.map((c) => ({ id: c.id, ref: c.ref, question: c.laura!.question, at: c.laura!.at })),
    cases: cases.filter((c) => !toCheck.has(String(c._id)) && !onlyLaura.has(String(c._id))).map((c) => ({ id: String(c._id), ref: c.orderNumber || "Caso", question: c.decisionQuestion ?? "", at: iso(c.updatedAt) })),
    waitingQuestions: waiting.filter((c) => c.status !== "respondido").map((c) => ({ id: String(c._id), ref: c.orderNumber || "Caso", question: c.decisionQuestion ?? "", at: iso(c.updatedAt) })),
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
