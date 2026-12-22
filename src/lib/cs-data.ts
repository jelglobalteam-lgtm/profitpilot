import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CsCase, type CsCaseDoc } from "@/models/CsCase";
import { CsTemplate, type CsTemplateDoc } from "@/models/CsTemplate";
import { CsCaseImage } from "@/models/CsCaseImage";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { normalizeCompensationKind, type CompensationStatus } from "@/lib/cs-compensation";
import { pickLastCustomerEmail } from "@/lib/cs-card-format";
import { addressNoticeWindow } from "@/lib/cs-address";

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

const DAY_MS = 86_400_000;
const HOUR_MS = 3_600_000;

/** Entradas da cronologia em que a rotina regista um email enviado ao cliente. */
const SENT_RE =
  /message sent successfully|\bresposta (aprovada )?enviada\b|resposta de cancelamento[^.;]{0,40} enviada\b|enviad[ao] automaticamente|pedido de informa[çc][ãa]o enviado|aviso de variante sem stock enviado/i;
/** Entradas que falam de um envio que não aconteceu ou ainda não aconteceu (retido, bloqueado, "NÃO enviada", "será enviada"). */
const NOT_SENT_RE = /n[ãa]o (foi )?enviad|retid|bloquead|nada enviado|ser[áa] enviad|por enviar/i;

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

/** Data do último email enviado ao cliente, segundo a cronologia (nunca no futuro: a rotina às vezes adianta a hora). */
function lastSentAt(timeline: CsCaseView["timeline"], now: number): number | null {
  let best: number | null = null;
  for (const t of timeline) {
    if (!t.at || !SENT_RE.test(t.summary) || NOT_SENT_RE.test(t.summary)) continue;
    const ms = new Date(t.at).getTime();
    if (best === null || ms > best) best = ms;
  }
  return best === null ? null : Math.min(best, now);
}

/** Entradas da cronologia que registam um email (ou formulário) recebido do cliente. */
const CUSTOMER_RE =
  /^\s*(caso reaberto[.:]?\s*)?(\d+\.?\s*[ºª]?\s*(email|contacto|mensagem)|\d+ emails|email\b(?!\s+movido|\s+de\s+morada\s+com\s+erro\s+enviado)|cliente\b|formul[áa]rio|pr[ée]-venda|novo email|nova mensagem)|^rotina[^:]{0,40}:\s*(o )?cliente (responde|volta a escrever|escreve|reenvia|insiste|envia)/i;

/**
 * Data do último email recebido do cliente. Usa o campo gravado pela rotina (lastCustomerEmailAt) e, na falta dele,
 * a cronologia: a hora que o texto da entrada cita ("Cliente (30/11 21:12 UTC") quando existe, senão a hora da entrada.
 */
function lastCustomerAt(timeline: CsCaseView["timeline"], stored: Date | null | undefined, openedAt: Date, now: number): number {
  let best = new Date(openedAt).getTime();
  if (stored) best = Math.max(best, new Date(stored).getTime());
  for (const t of timeline) {
    if (!t.at || !CUSTOMER_RE.test(t.summary)) continue;
    const at = new Date(t.at);
    let ms = at.getTime();
    const m = t.summary.slice(0, 80).match(/\b(\d{1,2})\/(\d{1,2})(?:\s+(\d{1,2}):(\d{2}))?/);
    if (m) {
      const cited = Date.UTC(at.getUTCFullYear(), Number(m[2]) - 1, Number(m[1]), m[3] ? Number(m[3]) : 12, m[4] ? Number(m[4]) : 0);
      if (cited <= ms + HOUR_MS * 3 && ms - cited <= 4 * DAY_MS) ms = cited;
    }
    if (ms > best) best = ms;
  }
  return Math.min(best, now);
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
  return d.threatAt ? { at: new Date(d.threatAt).toISOString(), text: d.threatText ?? "" } : null;
}

/** Seguimento prometido ao cliente e por cumprir (campo followUp, só das rotinas e fora do modelo: a app lê e nunca grava). */
function promisedNews(d: CsCaseDoc): string | null {
  const f = (d as { followUp?: { reason?: string; theme?: string; doneAt?: Date | null } | null }).followUp;
  if (!f || typeof f !== "object" || f.doneAt) return null;
  return `Prometemos notícias ao cliente: ${(f.reason || f.theme || "falta o resultado").trim()}`;
}

function toCaseView(d: CsCaseDoc, images: { id: string; name: string }[] = []): CsCaseView {
  const now = Date.now();
  const ageDays = Math.floor((now - new Date(d.openedAt).getTime()) / DAY_MS);
  const timeline = toTimeline(d);
  const sentMs = lastSentAt(timeline, now);
  return {
    id: String(d._id),
    store: d.store as CsStoreKey,
    status: d.status as CsStatus,
    classification: d.classification as CsClass,
    issueType: d.issueType as CsIssueType,
    customerName: d.customerName ?? "",
    customerEmail: d.customerEmail ?? "",
    language: d.language ?? "PT",
    orderNumber: d.orderNumber ?? "",
    items: d.items ?? "",
    complaintReason: d.complaintReason ?? "",
    orderValue: d.orderValue ?? "",
    trackingStatus: d.trackingStatus ?? "",
    timeline,
    offered: d.offered ?? "",
    requests: d.requests ?? "",
    ...lastCustomerEmail(timeline, d),
    templateId: d.templateId ?? "",
    templateLabel: d.templateLabel ?? "",
    proposedReply: d.proposedReply ?? "",
    proposedReplyPt: d.proposedReplyPt ?? "",
    managerNote: d.managerNote ?? "",
    decisionQuestion: d.decisionQuestion ?? "",
    decision: (d.decision as CsDecision | null) ?? null,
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
        }
      : null,
    pfDispute: d.pfDispute
      ? {
          status: d.pfDispute.status ?? "aberta",
          openedAt: d.pfDispute.openedAt ? new Date(d.pfDispute.openedAt).toISOString() : null,
          supplierReply: d.pfDispute.supplierReply ?? "",
          inOurInterest: d.pfDispute.inOurInterest ?? null,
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
    lastCustomerAt: new Date(lastCustomerAt(timeline, d.lastCustomerEmailAt, d.openedAt, now)).toISOString(),
    customerWrote: !!d.lastCustomerEmailAt || timeline.some((t) => !!t.at && CUSTOMER_RE.test(t.summary)),
    promisedNews: promisedNews(d),
    addressNotice: noticeView(addressNoticeWindow(timeline)),
    openedAt: new Date(d.openedAt).toISOString(),
    createdAt: new Date(d.createdAt ?? d.openedAt).toISOString(),
    updatedAt: new Date(d.updatedAt).toISOString(),
  };
}

function toTemplateView(d: CsTemplateDoc): CsTemplateView {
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
  };
}

export function toMiaView(d: CsMiaMessageDoc): CsMiaMessageView {
  return {
    id: String(d._id),
    direction: d.direction as CsMiaMessageView["direction"],
    status: d.status as CsMiaMessageView["status"],
    caseId: d.caseId ? String(d.caseId) : null,
    textPt: d.textPt ?? "",
    textEn: d.textEn ?? "",
    reply: d.reply ?? "",
    followUp: d.followUp ?? "",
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

export async function loadCsData(workspaceId: string) {
  await connectToDatabase();
  await ensureSeedTemplates(workspaceId);
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const [cases, templates, mia] = await Promise.all([
    CsCase.find({ workspaceId: wid, deletedAt: null })
      .sort({ updatedAt: -1 })
      .limit(500)
      .lean<CsCaseDoc[]>(),
    CsTemplate.find({ workspaceId: wid, deletedAt: null })
      .sort({ number: 1 })
      .lean<CsTemplateDoc[]>(),
    // As respostas importadas da conversa já não se mostram; só interessam as perguntas.
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, direction: "pergunta" })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean<CsMiaMessageDoc[]>(),
  ]);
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
  return {
    cases: cases.map((c) => toCaseView(c, byCase.get(String(c._id)) ?? [])),
    templates: templates.map(toTemplateView),
    mia: mia.map(toMiaView),
  };
}

export type CsData = Awaited<ReturnType<typeof loadCsData>>;
