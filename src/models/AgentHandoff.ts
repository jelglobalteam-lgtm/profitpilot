import mongoose, { Schema } from "mongoose";

/** Recado de um agente para outro (rotinas do Claude e Chefe). Regras em src/lib/handoffs-core.ts. */
const AgentHandoffSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    from: { type: String, required: true },
    to: { type: String, required: true },
    /** Encomenda ou assunto curto; é por aqui que se vê se já há um recado igual. */
    ref: { type: String, required: true },
    text: { type: String, required: true },
    dueAt: { type: Date, required: true },
    /** Quando o destinatário o leu. Um recado passado a outro volta a ficar por ler. */
    seenAt: { type: Date, default: null },
    doneAt: { type: Date, default: null },
    result: { type: String, default: "" },
    /** Quem o devolveu ao Chefe, e porquê. */
    returned: { type: [new Schema({ by: String, reason: String, at: Date }, { _id: false })], default: [] },
  },
  { timestamps: true, collection: "agent_handoffs" },
);
AgentHandoffSchema.index({ workspaceId: 1, doneAt: 1, to: 1 });

export type AgentHandoffDoc = mongoose.InferSchemaType<typeof AgentHandoffSchema> & { _id: mongoose.Types.ObjectId };

export const AgentHandoff =
  (mongoose.models.AgentHandoff as mongoose.Model<AgentHandoffDoc>) ||
  mongoose.model<AgentHandoffDoc>("AgentHandoff", AgentHandoffSchema);
