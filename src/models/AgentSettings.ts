import mongoose, { Schema } from "mongoose";

const who = { type: String, enum: ["claude", "codex", "gemini", ""] };

/** Que assistente faz cada tarefa, por espaço de trabalho. Sem valor, vale o de origem. */
const AgentSettingsSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, unique: true },
    tasks: { type: new Schema({ pesquisa: who, conferencia: who, cotacoes: who, criativos: who, textos: who }, { _id: false }), default: () => ({}) },
  },
  { timestamps: true, collection: "agent_settings" },
);

export type AgentSettingsDoc = mongoose.InferSchemaType<typeof AgentSettingsSchema> & { _id: mongoose.Types.ObjectId };
export const AgentSettings =
  (mongoose.models.AgentSettings as mongoose.Model<AgentSettingsDoc>) || mongoose.model<AgentSettingsDoc>("AgentSettings", AgentSettingsSchema);
