import mongoose, { Schema } from "mongoose";

/** Chave de um agente (Claude, Codex ou Gemini). Só se guarda o resumo da chave: a chave mostra-se uma única vez. */
const AgentKeySchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** As tarefas não estão na chave: escolhem-se nas Definições. */
    assistant: { type: String, enum: ["claude", "codex", "gemini"], required: true },
    keyHash: { type: String, required: true, unique: true },
    /** Últimos 4 caracteres, para a reconhecer na lista. */
    ending: { type: String, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    lastUsedAt: { type: Date, default: null },
    revokedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "agent_keys" },
);

export type AgentKeyDoc = mongoose.InferSchemaType<typeof AgentKeySchema> & { _id: mongoose.Types.ObjectId };
export const AgentKey =
  (mongoose.models.AgentKey as mongoose.Model<AgentKeyDoc>) || mongoose.model<AgentKeyDoc>("AgentKey", AgentKeySchema);
