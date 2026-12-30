import mongoose, { Schema } from "mongoose";
import { COMPENSATION_KINDS, COMPENSATION_STATUSES } from "@/lib/cs-compensation";
import {
  CS_CLASSES,
  CS_DECISIONS,
  CS_ISSUE_TYPES,
  CS_STATUSES,
  CS_STORES,
} from "@/lib/cs-types";
import { PHOTO_VERDICTS } from "@/lib/photo-check-core";

const TimelineSchema = new Schema(
  {
    n: { type: Number, default: 0 },
    at: { type: Date, default: null },
    summary: { type: String, default: "" },
    /** Entradas antigas gravadas com "text" em vez de "summary". */
    text: { type: String, default: "" },
    /** Email integral: "cliente" (recebido) ou "nos" (enviado). Vazio nas notas da rotina. */
    role: { type: String, default: "" },
    /** Texto integral do email na língua original, sem cortes. */
    emailOriginal: { type: String, default: "" },
    /** Tradução integral para PT-PT (vazio se o email já está em português). */
    emailPt: { type: String, default: "" },
  },
  { _id: false },
);

const CompensationSchema = new Schema(
  {
    kind: { type: String, enum: COMPENSATION_KINDS, required: true },
    percent: { type: Number, required: true },
    amount: { type: Number, required: true },
    /** Base negociada (valor pago pelos artigos em causa); null = todos os artigos que ficaram. */
    baseAmount: { type: Number, default: null },
    baseNote: { type: String, default: "" },
    /** Marca "negociada pelo Emanuel", só dada na app pelo proprietário; obrigatória fora do funil ou com base negociada. */
    negotiatedAt: { type: Date, default: null },
    negotiatedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    status: { type: String, enum: COMPENSATION_STATUSES, default: "proposta" },
    confirmedAt: { type: Date, default: null },
    confirmedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    executedAt: { type: Date, default: null },
    transactionId: { type: String, default: "" },
    error: { type: String, default: "" },
    /** Tentativas e início da execução em curso (src/lib/compensation-run-core.ts). */
    attempts: { type: Number, default: 0 },
    startedAt: { type: Date, default: null },
    /** Selo da app sobre o valor confirmado (approval-seal.ts): se o valor mudar depois do sim, não se executa. */
    approvalSeal: { type: String, default: "" },
    lastAttemptAt: { type: Date, default: null },
  },
  { _id: false },
);

/** Disputa aberta por nós no PrimeFlow, para o Emanuel a ver e a rotina a acompanhar. */
const PfDisputeSchema = new Schema(
  {
    status: { type: String, enum: ["aberta", "resposta_recebida", "resolvida", "recusada"], default: "aberta" },
    openedAt: { type: Date, default: null },
    lastCheckedAt: { type: Date, default: null },
    supplierReply: { type: String, default: "" },
    /** A resposta do fornecedor serve-nos (reembolso) ou não (alternativa que não aceitámos). */
    inOurInterest: { type: Boolean, default: null },
  },
  { _id: false },
);

const CsCaseSchema = new Schema(
  {
    workspaceId: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    store: { type: String, enum: CS_STORES, required: true, index: true },
    status: {
      type: String,
      enum: CS_STATUSES,
      default: "para_aprovar",
      index: true,
    },
    classification: { type: String, enum: CS_CLASSES, default: "amarelo" },
    issueType: { type: String, enum: CS_ISSUE_TYPES, default: "outro" },
    customerName: { type: String, default: "" },
    customerEmail: { type: String, default: "", index: true },
    language: { type: String, default: "PT" },
    orderNumber: { type: String, default: "", index: true },
    items: { type: String, default: "" },
    complaintReason: { type: String, default: "" },
    orderValue: { type: String, default: "" },
    trackingStatus: { type: String, default: "" },
    timeline: { type: [TimelineSchema], default: [] },
    offered: { type: String, default: "" },
    requests: { type: String, default: "" },
    lastCustomerEmailOriginal: { type: String, default: "" },
    lastCustomerEmailPt: { type: String, default: "" },
    templateId: { type: String, default: "" },
    templateLabel: { type: String, default: "" },
    proposedReply: { type: String, default: "" },
    proposedReplyPt: { type: String, default: "" },
    managerNote: { type: String, default: "" },
    decisionQuestion: { type: String, default: "" },
    /** Pedido à Laura com opções e o email de cada uma (src/lib/cs-laura.ts). A rotina grava a pergunta; a app, a escolha. */
    lauraAsk: {
      type: new Schema(
        {
          at: Date,
          question: { type: String, default: "" },
          options: { type: [new Schema({ label: String, reply: String, replyPt: String, cost: { type: Number, default: null }, costNote: String, recommended: Boolean }, { _id: false })], default: [] },
          chosen: { type: Number, default: null },
          chosenAt: { type: Date, default: null },
          fromStatus: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: null,
    },
    /** Quando a app viu esta pergunta pela primeira vez (mia-review.ts): updatedAt muda por outras razões. */
    questionSeen: { type: new Schema({ text: String, at: Date }, { _id: false }), default: undefined },
    decision: { type: String, enum: [...CS_DECISIONS, null], default: null },
    /** Escalado pelo Emanuel: vale para todos os casos da mesma encomenda (src/lib/cs-escalation.ts). Só a app grava. */
    escalation: {
      type: new Schema({ at: Date, by: { type: Schema.Types.ObjectId, ref: "User" }, note: { type: String, default: "" }, fromStatus: { type: String, default: "" }, fromRejection: { type: new Schema({ at: Date, by: Schema.Types.ObjectId, note: String }, { _id: false }), default: null } }, { _id: false }),
      default: null,
    },
    compensation: { type: CompensationSchema, default: null },
    pfDispute: { type: PfDisputeSchema, default: null },
    /** Resposta à comparação das fotografias do cliente com as do site (src/lib/photo-check-core.ts), com as fotografias que havia. */
    photoCheck: {
      type: new Schema(
        {
          at: Date,
          by: { type: Schema.Types.ObjectId, ref: "User" },
          photoCount: Number,
          items: { type: [new Schema({ key: String, title: String, verdict: { type: String, enum: PHOTO_VERDICTS } }, { _id: false })], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },
    /** Uma disputa está a ser aberta agora: impede que dois toques abram duas. */
    disputeLockAt: { type: Date, default: null },
    /** Morada ajustada na PrimeFlow (pela rotina ou pelo Emanuel). */
    addressAdjusted: {
      type: new Schema({ done: Boolean, at: Date, orderName: String, address: String, customerNotifiedAt: Date }, { _id: false }),
      default: null,
    },
    /** Ligação para o email do cliente no webmail (onde estão as fotografias) e número de fotografias. */
    photosLink: {
      type: new Schema({ url: String, count: Number }, { _id: false }),
      default: null,
    },
    /** Decisão "não responder": quando a rotina moveu o email do cliente para Respondidos. */
    emailFiledAt: { type: Date, default: null },
    /** Data de receção do último email do cliente, gravada pela rotina quando o regista. */
    lastCustomerEmailAt: { type: Date, default: null },
    /** Ameaça do cliente de chargeback ou de contestar o pagamento (banco, cartão, PayPal): quando e o que disse, gravado pela rotina. */
    threatAt: { type: Date, default: null },
    threatText: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
    /** Contador do template somado pela última aprovação (approvedClean ou approvedEdited), para a reversão o descontar. */
    templateCountedAs: { type: String, default: "" },
    /** Envio da resposta pela ligação de email: reserva, enviado ou falhou (ver src/lib/mail/case-send-core.ts). */
    sendState: {
      type: new Schema({ stage: String, messageId: String, at: Date, error: String }, { _id: false }),
      default: null,
    },
    /** Promessa de notícias fechada pela app por a entrega estar confirmada (src/lib/cs-promise.ts). */
    promiseClosed: { type: new Schema({ at: Date, reason: String }, { _id: false }), default: null },
    /** Anexos que seguem com a resposta (ficheiros em cs_case_images com purpose "resposta"). */
    attachments: {
      type: [
        new Schema(
          { name: String, imageId: Schema.Types.ObjectId, contentType: String, size: Number, addedAt: Date },
          { _id: false },
        ),
      ],
      default: [],
    },
    decidedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    /** Máximo que o Emanuel autorizou gastar com o que a resposta aprovada promete (0 = nada), com o selo da app. */
    costPromise: { type: new Schema({ maxEur: Number, sentences: [String], at: Date, seal: String }, { _id: false }), default: null },
    openedAt: { type: Date, default: () => new Date() },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "cs_cases" },
);

CsCaseSchema.index({ workspaceId: 1, status: 1, store: 1, updatedAt: -1 });

export type CsCaseDoc = mongoose.InferSchemaType<typeof CsCaseSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
  updatedAt: Date;
};

export const CsCase =
  (mongoose.models.CsCase as mongoose.Model<CsCaseDoc>) ||
  mongoose.model<CsCaseDoc>("CsCase", CsCaseSchema);
