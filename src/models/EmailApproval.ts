import mongoose, { Schema } from "mongoose";

export const EMAIL_APPROVAL_STATUSES = ["proposed", "sending", "incomplete", "done", "rejected", "stopped"] as const;
export type EmailApprovalStatus = (typeof EMAIL_APPROVAL_STATUSES)[number];
/** Ainda por fechar: só pode haver um destes por loja. */
export const OPEN_STATUSES: EmailApprovalStatus[] = ["proposed", "sending", "incomplete"];

/** Um email único à espera do sim, ou já decidido. Guarda números de cliente da Shopify, nunca nomes nem emails. */
const EmailApprovalSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    /** Verdadeiro enquanto está por fechar; o índice único impede dois ao mesmo tempo. */
    open: { type: Boolean, default: true },
    status: { type: String, enum: EMAIL_APPROVAL_STATUSES, default: "proposed" },
    subject: { type: String, required: true },
    text: { type: String, required: true },
    textPt: { type: String, required: true },
    customerIds: { type: [String], default: [] },
    withCase: { type: Number, default: 0 },
    preparedAt: { type: Date, required: true },
    preparedBy: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
    decidedBy: { type: String, default: "" },
    seal: { type: String, default: "" },
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    sentIds: { type: [String], default: [] },
    /** Aprovados que, na hora, já não cumpriam as condições. */
    dropped: { type: Number, default: 0 },
    error: { type: String, default: "" },
  },
  { timestamps: true, collection: "email_approvals" },
);
EmailApprovalSchema.index({ storeId: 1 }, { unique: true, partialFilterExpression: { open: true } });
EmailApprovalSchema.index({ storeId: 1, decidedAt: -1 });

export type EmailApprovalDoc = mongoose.InferSchemaType<typeof EmailApprovalSchema> & { _id: mongoose.Types.ObjectId };

export const EmailApproval =
  (mongoose.models.EmailApproval as mongoose.Model<EmailApprovalDoc>) || mongoose.model<EmailApprovalDoc>("EmailApproval", EmailApprovalSchema as unknown as Schema<EmailApprovalDoc>);
