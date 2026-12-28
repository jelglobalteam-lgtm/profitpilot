import mongoose, { Schema } from "mongoose";

export const DECISION_STATUSES = ["simulated", "proposed", "approved", "executing", "done", "failed", "unconfirmed", "rejected", "expired"] as const;
export type DecisionStatus = (typeof DECISION_STATUSES)[number];

/** Uma mudança proposta pela Agência numa campanha. As que ficam na mesma não se guardam aqui. */
const AgencyDecisionSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    /** Dia na conta Google. A aprovação só vale nesse dia. */
    dateKey: { type: String, required: true },
    campaignId: { type: String, required: true },
    campaignName: { type: String, default: "" },
    action: { type: String, enum: ["raise", "cut", "pause", "resume"], required: true },
    before: { type: Number, default: null },
    after: { type: Number, default: null },
    currency: { type: String, default: "" },
    byState: { type: Boolean, default: false },
    reason: { type: String, default: "" },
    numbers: { type: Schema.Types.Mixed, default: null },
    status: { type: String, enum: DECISION_STATUSES, required: true },
    decidedBy: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
    seal: { type: String, default: "" },
    finishedAt: { type: Date, default: null },
    error: { type: String, default: "" },
  },
  { timestamps: true, collection: "agency_decisions" },
);

AgencyDecisionSchema.index({ storeId: 1, dateKey: 1, campaignId: 1, action: 1 }, { unique: true });
AgencyDecisionSchema.index({ workspaceId: 1, status: 1, createdAt: -1 });

export type AgencyDecisionDoc = mongoose.InferSchemaType<typeof AgencyDecisionSchema> & { _id: mongoose.Types.ObjectId; createdAt: Date };

export const AgencyDecision =
  (mongoose.models.AgencyDecision as mongoose.Model<AgencyDecisionDoc>) || mongoose.model<AgencyDecisionDoc>("AgencyDecision", AgencyDecisionSchema);
