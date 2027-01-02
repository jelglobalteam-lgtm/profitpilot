import "server-only";
import mongoose, { type PipelineStage } from "mongoose";
import { isMiaAsk } from "@/lib/cs-mia-batch";
import { connectToDatabase } from "@/lib/db";
import { loadMiaAsks } from "@/lib/mia-asks-read";
import { miaAfterQuestions } from "@/lib/mia-review";
import type { GroupMessage } from "@/lib/mia-asked-core";
import { CsCase, type CsCaseDoc } from "@/models/CsCase";
import { CsTemplate, type CsTemplateDoc } from "@/models/CsTemplate";
import { CsCaseImage } from "@/models/CsCaseImage";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { normalizeCompensationKind, type CompensationStatus } from "@/lib/cs-compensation";
import { compensationHold } from "@/lib/compensation-hold";
import { caseTexts, plainText } from "@/lib/cs-case-search";
import { caseTextOf, isLite, LITE_FILTER, LITE_LEAVES_OUT, MAX_CASES, olderFilter, olderReadFilter, TEXTS_PER_PAGE, type CaseText, type OlderRead } from "@/lib/cs-case-lite";
import { pickLastCustomerEmail } from "@/lib/cs-card-format";
import { noticeWindow } from "@/lib/cs-address";
import { latestCustomerAt } from "@/lib/cs-contact";
import { timelineFacts, timelineFactsStages, type TimelineFacts } from "@/lib/cs-timeline-facts";
import { outreachOf } from "@/lib/cs-outreach";
import { escalationOf, type EscalationSource } from "@/lib/cs-escalation";
import type { PhotoVerdict } from "@/lib/photo-check-core";

function noticeView(w: { sentAt: Date; deadline: Date } | null): { sentAt: string; deadline: string } | null {
  return w ? { sentAt: w.sentAt.toISOString(), deadline: w.deadline.toISOString() } : null;
}
import { CS_SEED_TEMPLATES } from "@/lib/cs-seed";
import type {
  CsCaseView,
  CsMiaMessageView,
  CsTemplateView,
  CsStoreKey,
  CsStatus,
  CsClass,
  CsIssueType,
  CsDecision,
} from "@/lib/cs-types";
import { templateAutoState } from "@/lib/cs-auto-templates";
import { loadTrials } from "@/lib/cs-auto-trial";
import type { TrialView } from "@/lib/cs-auto-trial-core";

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

function toTimeline(d: CsCaseDoc): CsCaseView["timeline"] {
  // Tolera entradas mal gravadas: arrays aninhados (achatam-se) e datas inválidas (ficam sem data).
  return ((d.timeline ?? []) as unknown[])
    .flat()
    .filter((t): t is NonNullable<CsCaseDoc["timeline"]>[number] => !!t && typeof t === "object")
    .map((t, i) => {
      const at = t.at ? new Date(t.at) : null;
      return {
        n: t.n || i + 1,
        at: at && !Number.isNaN(at.getTime()) ? at.toISOString() : null,
        summary: t.summary || t.text || "",
        role: t.role === "cliente" || t.role === "nos" ? t.role : "",
        emailOriginal: t.emailOriginal || "",
        emailPt: t.emailPt || "",
      };
    });
}

/**
 * Último email do cliente mostrado no cartão. A rotina grava o texto integral de cada email do cliente na cronologia
 * (role "cliente", emailOriginal, emailPt) e nem sempre atualiza os campos lastCustomerEmail*: a 15/12/2026 havia 36
 * casos com o cartão a mostrar um email antigo ou nenhum. A cronologia manda; os campos ficam como reserva.
 */
function lastCustomerEmail(
  timeline: CsCaseView["timeline"],
  d: CsCaseDoc,
): Pick<CsCaseView, "lastCustomerEmailOriginal" | "lastCustomerEmailPt" | "lastCustomerEmailNewerSummary" | "lastCustomerEmailAt"> {
  const fieldsAt = d.lastCustomerEmailAt ? new Date(d.lastCustomerEmailAt).toISOString() : null;
  const r = pickLastCustomerEmail(timeline, { original: d.lastCustomerEmailOriginal ?? "", pt: d.lastCustomerEmailPt ?? "", at: fieldsAt });
  // lastCustomerEmailPt vazio quando não há tradução: o cartão mostra o original e diz que falta a tradução.
  return {
    lastCustomerEmailOriginal: r.original,
    lastCustomerEmailPt: r.pt,
    lastCustomerEmailNewerSummary: r.newerSummary,
    lastCustomerEmailAt: fieldsAt,
  };
}

/** Ameaça de chargeback ou de contestar o pagamento no banco ou no PayPal, gravada pela rotina (threatAt). */
function threatOf(d: CsCaseDoc): CsCaseView["threat"] {
  return d.threatAt ? { at: new Date(d.threatAt).toISOString(), text: plainText(d.threatText) } : null;
}

/** Quando a rotina propôs o seguimento prometido ao cliente (campo followUp, só das rotinas e fora do modelo: a app lê e nunca grava). */
function followUpProposedAt(d: CsCaseDoc): string | null {
  const at = (d as { followUp?: { proposedAt?: Date | null } | null }).followUp?.proposedAt;
  const ms = at ? new Date(at).getTime() : NaN;
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** Seguimento prometido ao cliente e por cumprir (campo followUp, só das rotinas e fora do modelo: a app lê e nunca grava). */
function promisedNews(d: CsCaseDoc): string | null {
  const f = (d as { followUp?: { reason?: string; theme?: string; doneAt?: Date | null } | null }).followUp;
  if (!f || typeof f !== "object" || f.doneAt) return null;
  return `Prometemos notícias ao cliente: ${(plainText(f.reason) || plainText(f.theme) || "falta o resultado").trim()}`;
}

/** Um caso da lista: os que vêm leves trazem os factos da cronologia em vez dela. */
type ListedCase = CsCaseDoc & { facts?: TimelineFacts };

export function toCaseView(d: ListedCase, images: { id: string; name: string }[] = []): CsCaseView {
  const now = Date.now();
  const ageDays = Math.floor((now - new Date(d.openedAt).getTime()) / DAY_MS);
  const timeline = toTimeline(d);
  const facts = d.facts ?? timelineFacts(timeline);
  const sentMs = facts.sentAt ? Math.min(facts.sentAt.getTime(), now) : null;
  const customerAt = new Date(latestCustomerAt(facts.customerAt?.getTime() ?? null, d.lastCustomerEmailAt, d.openedAt, now)).toISOString();
  const customerWrote = !!d.lastCustomerEmailAt || !!facts.customerAt;
  return {
    id: String(d._id),
    store: d.store as CsStoreKey,
    status: d.status as CsStatus,
    classification: d.classification as CsClass,
    issueType: d.issueType as CsIssueType,
    ...caseTexts(d),
    language: d.language ?? "PT",
    orderValue: d.orderValue ?? "",
    timeline,
    timelineCount: facts.count,
    lastInAt: facts.lastInAt?.toISOString() ?? null,
    noReplyAt: facts.noReplyAt?.toISOString() ?? null,
    ...lastCustomerEmail(timeline, d),
    templateId: d.templateId ?? "",
    proposedReply: d.proposedReply ?? "",
    proposedReplyPt: d.proposedReplyPt ?? "",
    decision: (d.decision as CsDecision | null) ?? null,
    decidedAt: d.decidedAt ? new Date(d.decidedAt).toISOString() : null,
    compensation: d.compensation
      ? {
          // Mostra "reembolso" (nome que as rotinas também escrevem) como reembolso_parcial.
          kind: normalizeCompensationKind(d.compensation.kind) ?? d.compensation.kind,
          percent: d.compensation.percent,
          amount: d.compensation.amount,
          baseAmount: typeof d.compensation.baseAmount === "number" ? d.compensation.baseAmount : null,
          baseNote: d.compensation.baseNote ?? "",
          negotiatedAt: d.compensation.negotiatedAt ? new Date(d.compensation.negotiatedAt).toISOString() : null,
          status: d.compensation.status as CompensationStatus,
          executedAt: d.compensation.executedAt ? new Date(d.compensation.executedAt).toISOString() : null,
          transactionId: d.compensation.transactionId ?? "",
          error: d.compensation.error ?? "",
          hold: compensationHold(String(d._id), d.compensation),
        }
      : null,
    pfDispute: d.pfDispute
      ? {
          status: d.pfDispute.status ?? "aberta",
          openedAt: d.pfDispute.openedAt ? new Date(d.pfDispute.openedAt).toISOString() : null,
          solution: d.pfDispute.solution ?? "",
          supplierReply: d.pfDispute.supplierReply ?? "",
          inOurInterest: d.pfDispute.inOurInterest ?? null,
        }
      : null,
    photoCheck: d.photoCheck
      ? {
          at: d.photoCheck.at ? new Date(d.photoCheck.at).toISOString() : "",
          photoCount: d.photoCheck.photoCount ?? 0,
          items: (d.photoCheck.items ?? []).map((i) => ({ key: i.key ?? "", title: i.title ?? "", verdict: i.verdict as PhotoVerdict })),
        }
      : null,
    addressAdjusted: d.addressAdjusted
      ? {
          done: !!d.addressAdjusted.done,
          at: d.addressAdjusted.at ? new Date(d.addressAdjusted.at).toISOString() : null,
          orderName: d.addressAdjusted.orderName ?? "",
          address: d.addressAdjusted.address ?? "",
          customerNotifiedAt: d.addressAdjusted.customerNotifiedAt ? new Date(d.addressAdjusted.customerNotifiedAt).toISOString() : null,
        }
      : null,
    images,
    attachments: (d.attachments ?? [])
      .filter((a) => a?.imageId)
      .map((a) => ({
        id: String(a.imageId),
        name: a.name ?? "",
        contentType: a.contentType ?? "",
        size: a.size ?? 0,
      })),
    photosLink:
      d.photosLink?.url && /^https:\/\/mail\.hostinger\.com\//.test(d.photosLink.url)
        ? { url: d.photosLink.url, count: d.photosLink.count ?? 0 }
        : null,
    emailFiledAt: d.emailFiledAt ? new Date(d.emailFiledAt).toISOString() : null,
    ageDays: Math.max(0, ageDays),
    lastSentAt: sentMs === null ? null : new Date(sentMs).toISOString(),
    lastSentHours: sentMs === null ? null : (now - sentMs) / HOUR_MS,
    threat: threatOf(d),
    lastCustomerAt: customerAt,
    customerWrote,
    outreach: outreachOf({
      status: d.status,
      proposedReply: d.proposedReply ?? "",
      proposedReplyPt: d.proposedReplyPt ?? "",
      timeline,
      customerWrote,
      lastCustomerAt: customerAt,
      followUpProposedAt: followUpProposedAt(d),
      templateLabel: plainText(d.templateLabel),
    }),
    promisedNews: promisedNews(d),
    addressNotice: noticeView(facts.noticeAt && noticeWindow(facts.noticeAt)),
    openedAt: new Date(d.openedAt).toISOString(),
    createdAt: new Date(d.createdAt ?? d.openedAt).toISOString(),
    updatedAt: new Date(d.updatedAt).toISOString(),
  };
}

function toTemplateView(d: CsTemplateDoc, trial: TrialView | null): CsTemplateView {
  return {
    id: String(d._id),
    number: d.number,
    store: d.store as CsTemplateView["store"],
    language: d.language ?? "PT",
    label: d.label,
    classification: d.classification as CsClass,
    body: d.body ?? "",
    autoSend: !!d.autoSend && !d.alwaysManual,
    approvedClean: d.approvedClean ?? 0,
    approvedEdited: d.approvedEdited ?? 0,
    alwaysManual: !!d.alwaysManual,
    autoState: templateAutoState({
      number: d.number,
      autoSend: !!d.autoSend,
      alwaysManual: !!d.alwaysManual,
      approvedClean: d.approvedClean ?? 0,
    }),
    trial,
  };
}

export function toMiaView(d: CsMiaMessageDoc): CsMiaMessageView {
  return {
    id: String(d._id),
    direction: isMiaAsk(d) ? "pergunta" : "pedido",
    status: d.status as CsMiaMessageView["status"],
    caseId: d.caseId ? String(d.caseId) : null,
    textPt: plainText(d.textPt),
    textEn: plainText(d.textEn),
    reply: plainText(d.reply),
    followUp: plainText(d.followUp),
    sentCount: typeof d.sentCount === "number" ? d.sentCount : 0,
    reviewed: d.reviewed !== false,
    replyReviewed: typeof d.replyReviewed === "boolean" ? d.replyReviewed : null,
    createdAt: new Date(d.createdAt).toISOString(),
    updatedAt: new Date((d as { updatedAt?: Date }).updatedAt ?? d.createdAt).toISOString(),
  };
}

export async function ensureSeedTemplates(workspaceId: string): Promise<void> {
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const count = await CsTemplate.countDocuments({ workspaceId: wid });
  if (count > 0) return;
  await CsTemplate.insertMany(
    CS_SEED_TEMPLATES.map((t, i) => ({
      workspaceId: wid,
      number: i + 1,
      store: "all",
      language: "PT",
      label: t.label,
      classification: t.classification,
      alwaysManual: t.classification === "vermelho",
    })),
  );
}

const toSource = (d: Pick<CsCaseDoc, "_id" | "store" | "orderNumber" | "escalation">): EscalationSource => ({ id: String(d._id), store: d.store, orderNumber: plainText(d.orderNumber), escalation: d.escalation });

/** Campos dos envios e das rotinas que a lista não usa. */
const NOT_LISTED = ["workspaceId", "deletedAt", "sendState", "emailLink", "emailSubject", "decidedBy", "templateCountedAs", "costPromise", "disputeLockAt", "promiseClosed"];

/** Casos sem a cronologia, os emails e a resposta. */
const readLite = (match: PipelineStage.Match["$match"]) =>
  CsCase.aggregate<ListedCase>([
    { $match: match },
    { $sort: { updatedAt: -1 } },
    { $limit: MAX_CASES },
    ...timelineFactsStages,
    { $unset: ["timeline.emailOriginal", "timeline.emailPt", ...LITE_LEAVES_OUT, ...NOT_LISTED] },
  ]);

/** Os casos mais recentes, sem os resolvidos há dias (loadOlderCases). Os que não esperam decisão vêm leves (LITE_FILTER). */
async function listCases(wid: mongoose.Types.ObjectId, now: number): Promise<ListedCase[]> {
  const base = { workspaceId: wid, deletedAt: null };
  const [full, lite] = await Promise.all([
    CsCase.find({ ...base, $nor: [LITE_FILTER] }).sort({ updatedAt: -1 }).limit(MAX_CASES).lean<CsCaseDoc[]>(),
    readLite({ ...base, ...LITE_FILTER, $nor: [olderFilter(now)] }),
  ]);
  // Um caso que mude de estado entre as duas leituras pode vir nas duas: fica a mais recente.
  const byId = new Map<string, ListedCase>();
  for (const c of [...lite, ...full]) {
    const had = byId.get(String(c._id));
    if (!had || new Date(c.updatedAt) >= new Date(had.updatedAt)) byId.set(String(c._id), c);
  }
  return [...byId.values()].sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime()).slice(0, MAX_CASES);
}

/** As fotografias do cliente de cada caso. */
async function imagesOf(wid: mongoose.Types.ObjectId, cases: ListedCase[]) {
  const imgs = await CsCaseImage.find(
    // Os anexos da nossa resposta mostram-se à parte, não nas fotografias do cliente.
    { workspaceId: wid, caseId: { $in: cases.map((c) => c._id) }, purpose: { $ne: "resposta" } },
    { name: 1, caseId: 1 },
  )
    .sort({ createdAt: 1 })
    .lean<{ _id: mongoose.Types.ObjectId; name: string; caseId: mongoose.Types.ObjectId }[]>();
  const byCase = new Map<string, { id: string; name: string }[]>();
  for (const i of imgs) {
    const k = String(i.caseId);
    byCase.set(k, [...(byCase.get(k) ?? []), { id: String(i._id), name: i.name ?? "" }]);
  }
  return byCase;
}

/** Os casos resolvidos há dias, que a página lê depois de abrir. Fechados e sem perguntas: não têm marca de escalado nem avisos da Mia. */
export async function loadOlderCases(workspaceId: string): Promise<OlderRead<CsCaseView>> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const filter = olderReadFilter(Date.now());
  const cases = await readLite({ workspaceId: wid, deletedAt: null, ...filter });
  const byCase = await imagesOf(wid, cases);
  return { workspaceId, before: filter.updatedAt.$lt.toISOString(), cases: cases.map((c) => ({ ...toCaseView(c, byCase.get(String(c._id)) ?? []), lite: isLite(c), miaNews: null, escalated: null })) };
}

/** O texto dos emails dos casos que a lista trouxe sem ele: de um caso, ao abri-lo, ou de todos, ao procurar, por partes (a Vercel limita o tamanho de cada resposta). */
export async function loadCaseTexts(workspaceId: string, caseId?: string, page = 0): Promise<CaseText[]> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const docs = await CsCase.find({ workspaceId: wid, deletedAt: null, ...(caseId ? { _id: new mongoose.Types.ObjectId(caseId) } : LITE_FILTER) })
    .sort({ _id: 1 })
    .skip(page * TEXTS_PER_PAGE)
    .limit(TEXTS_PER_PAGE)
    .lean<CsCaseDoc[]>();
  return docs.map((d) => caseTextOf(toCaseView(d)));
}

export async function loadCsData(workspaceId: string, askedRead?: Promise<{ mia: GroupMessage[] }>, asksRead = loadMiaAsks(workspaceId)) {
  await connectToDatabase();
  await ensureSeedTemplates(workspaceId);
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const now = Date.now();
  const [cases, older, address, templates, mia, escalated] = await Promise.all([
    listCases(wid, now),
    CsCase.countDocuments({ workspaceId: wid, deletedAt: null, ...olderFilter(now) }),
    CsCase.find({ workspaceId: wid, deletedAt: null, issueType: "alteracao_morada" }).select("_id").lean<Pick<CsCaseDoc, "_id">[]>(),
    CsTemplate.find({ workspaceId: wid, deletedAt: null })
      .sort({ number: 1 })
      .lean<CsTemplateDoc[]>(),
    // As respostas importadas da conversa já não se mostram; só interessam as perguntas.
    asksRead,
    // À parte da lista: o caso em que se escalou a encomenda pode já estar fechado há muito.
    CsCase.find({ workspaceId: wid, deletedAt: null, "escalation.at": { $ne: null } })
      .select("store orderNumber escalation")
      .lean<Pick<CsCaseDoc, "_id" | "store" | "orderNumber" | "escalation">[]>(),
  ]);
  const sources = escalated.map(toSource);
  // Só um aviso: se não se conseguir ler, a página abre na mesma.
  const news = await miaAfterQuestions(wid, cases, new Date(), askedRead).catch((e): Awaited<ReturnType<typeof miaAfterQuestions>> => {
    console.error("[atendimento] mensagens da Mia por cruzar com as perguntas:", e);
    return new Map();
  });
  // A resposta da Mia só se mostra nos pedidos de alteração de morada.
  const addressIds = new Set(address.map((c) => String(c._id)));
  const replied = mia.filter((m) => m.caseId && addressIds.has(String(m.caseId))).map((m) => m._id);
  const replies = new Map((replied.length ? await CsMiaMessage.find({ _id: { $in: replied } }).select("reply").lean<Pick<CsMiaMessageDoc, "_id" | "reply">[]>() : []).map((m) => [String(m._id), m.reply]));
  // O ensaio é só informação: se não se conseguir ler, a página abre na mesma.
  const trials = await loadTrials(wid).catch((e): Map<number, TrialView> => {
    console.error("[atendimento] ensaio do envio automático:", e);
    return new Map();
  });
  const byCase = await imagesOf(wid, cases);
  return {
    /** De quem são os casos, para o ecrã não misturar contas, e que resolvidos faltam na lista: quantos e os que mudaram antes de quando. */
    workspaceId,
    olderCount: Math.min(older, MAX_CASES),
    olderBefore: olderFilter(now).updatedAt.$lt.toISOString(),
    cases: cases.map((c) => ({ ...toCaseView(c, byCase.get(String(c._id)) ?? []), lite: isLite(c), miaNews: news.get(String(c._id)) ?? null, escalated: escalationOf({ ...toSource(c), status: c.status as CsStatus, decision: (c.decision as CsDecision | null) ?? null, decidedAt: c.decidedAt }, sources) })),
    templates: templates.map((t) => toTemplateView(t, trials.get(t.number) ?? null)),
    mia: mia.map((m) => toMiaView({ ...m, reply: replies.get(String(m._id)) ?? "" })),
  };
}

export type CsData = Awaited<ReturnType<typeof loadCsData>>;
