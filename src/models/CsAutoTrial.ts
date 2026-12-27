import mongoose, { Schema } from "mongoose";

/** Ensaio do envio automático (cs-auto-trial-core.ts): um registo por decisão na app. Só se lê; nada sai por causa dele. */
const CsAutoTrialSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    caseId: { type: Schema.Types.ObjectId, ref: "CsCase", required: true },
    orderNumber: { type: String, default: "" },
    templateNumber: { type: Number, required: true },
    decidedAt: { type: Date, required: true },
    result: { type: String, required: true },
    wouldSend: { type: Boolean, required: true },
    blocks: { type: [{ _id: false, step: String, why: String }], default: [] },
  },
  { collection: "cs_auto_trials", versionKey: false },
);

CsAutoTrialSchema.index({ caseId: 1, decidedAt: 1 }, { unique: true });
CsAutoTrialSchema.index({ workspaceId: 1, decidedAt: -1 });

export type CsAutoTrialDoc = mongoose.InferSchemaType<typeof CsAutoTrialSchema> & { _id: mongoose.Types.ObjectId };

export const CsAutoTrial =
  (mongoose.models.CsAutoTrial as mongoose.Model<CsAutoTrialDoc>) || mongoose.model<CsAutoTrialDoc>("CsAutoTrial", CsAutoTrialSchema);
