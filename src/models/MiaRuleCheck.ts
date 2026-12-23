import mongoose, { Schema } from "mongoose";

/** Comparação de uma mensagem do fornecedor com as nossas regras: uma linha por mensagem do grupo. Ver src/lib/mia-rules-core.ts. */
const MiaRuleCheckSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    /** Id da mensagem no WhatsApp: várias mensagens podem ter a mesma hora ao segundo. */
    msgId: { type: String, required: true },
    at: { type: Date, required: true },
    text: { type: String, default: "" },
    kind: { type: String, enum: ["regra", "caso", "nada"], required: true },
    compared: { type: String, enum: ["", "igual", "completa", "contradiz"], default: "" },
    /** A nossa frase com que se comparou e onde está escrita. */
    ours: { type: String, default: "" },
    source: { type: String, default: "" },
    by: { type: String, default: "" },
    checkedAt: { type: Date, required: true },
    /** Só numa contradição: o que se decidiu. */
    decision: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
  },
  { timestamps: false, collection: "cs_mia_rule_checks" },
);

MiaRuleCheckSchema.index({ workspaceId: 1, msgId: 1 }, { unique: true });
MiaRuleCheckSchema.index({ workspaceId: 1, kind: 1, at: -1 });

export type MiaRuleCheckDoc = mongoose.InferSchemaType<typeof MiaRuleCheckSchema> & { _id: mongoose.Types.ObjectId };

export const MiaRuleCheck =
  (mongoose.models.MiaRuleCheck as mongoose.Model<MiaRuleCheckDoc>) || mongoose.model<MiaRuleCheckDoc>("MiaRuleCheck", MiaRuleCheckSchema);
