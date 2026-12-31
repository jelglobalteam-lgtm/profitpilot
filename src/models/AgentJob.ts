import mongoose, { Schema } from "mongoose";

/** Trabalho pedido a um assistente. Pode ser feito pelo agente ligado ou à mão, por uma pessoa. */
const AgentJobSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", required: true },
    kind: { type: String, enum: ["criativos"], default: "criativos" },
    status: { type: String, enum: ["em_fila", "a_trabalhar", "pronto", "falhou", "cancelado"], default: "em_fila" },
    pieceIds: { type: [Schema.Types.ObjectId], default: [] },
    referenceAssetId: { type: Schema.Types.ObjectId, ref: "CollectionBuildAsset", default: null },
    /** Correção: a primeira imagem da série, para contar as tentativas. */
    rootAssetId: { type: Schema.Types.ObjectId, ref: "CollectionBuildAsset", default: null },
    style: { type: String, default: "" },
    note: { type: String, default: "" },
    formats: { type: [String], default: [] },
    count: { type: Number, required: true },
    delivered: { type: Number, default: 0 },
    attempts: { type: Number, default: 0 },
    /** Feito à mão: o agente não lhe pega. */
    manual: { type: Boolean, default: false },
    lockedUntil: { type: Date, default: null },
    keyId: { type: Schema.Types.ObjectId, ref: "AgentKey", default: null },
    /** Quem o fez por último: "claude", "codex" ou "gemini". */
    assistant: { type: String, default: "" },
    error: { type: String, default: "" },
    requestedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    requestedByName: { type: String, default: "" },
    finishedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "agent_jobs" },
);
AgentJobSchema.index({ workspaceId: 1, status: 1, createdAt: 1 });
AgentJobSchema.index({ buildId: 1, createdAt: -1 });

export type AgentJobDoc = mongoose.InferSchemaType<typeof AgentJobSchema> & { _id: mongoose.Types.ObjectId };
export const AgentJob =
  (mongoose.models.AgentJob as mongoose.Model<AgentJobDoc>) || mongoose.model<AgentJobDoc>("AgentJob", AgentJobSchema);
