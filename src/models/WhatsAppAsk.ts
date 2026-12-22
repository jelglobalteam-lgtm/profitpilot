import mongoose, { Schema } from "mongoose";

/**
 * Pedido de uma pessoa ao Chefe no grupo da equipa. Guarda quem pediu e a que mensagens se refere, para nunca ficar
 * sem resposta. O texto está em whatsapp_messages. Regras em lib/team-asks-core.ts.
 */
const WhatsAppAskSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    chatJid: { type: String, required: true },
    senderJid: { type: String, required: true },
    senderName: { type: String, default: "" },
    /** Mensagens do pedido, pela ordem de chegada. Cita-se a última. */
    msgIds: [{ type: String }],
    /** Endereço de quem escreveu tal como veio na mensagem, para citar e reagir. */
    participant: { type: String, default: "" },
    status: {
      type: String,
      enum: ["aberto", "a_avaliar", "espera_emanuel", "espera_pessoa", "respondido", "fechado"],
      default: "aberto",
    },
    /** Desde quando está neste estado. */
    since: { type: Date, required: true },
    askedAt: { type: Date, required: true },
    /** O que falta saber ou decidir, escrito pelo Chefe. */
    note: { type: String, default: "" },
    /** Resposta na fila (whatsapp_outbox), ainda por confirmar pela ponte. */
    replyId: { type: Schema.Types.ObjectId, ref: "WhatsAppOutbox", default: null },
    /** Próximo aviso ao Chefe, último aviso e quantos já houve neste estado. */
    wakeAt: { type: Date, default: null },
    lastWakeAt: { type: Date, default: null },
    wakes: { type: Number, default: 0 },
    /** Falou com o Chefe (nome, menção, citação). Falso: só está aqui por ser alguém a quem ele está sempre atento. */
    direct: { type: Boolean, default: true },
    /** Já se reagiu com 👀. */
    reacted: { type: Boolean, default: false },
  },
  { timestamps: true, collection: "whatsapp_asks" },
);

WhatsAppAskSchema.index({ workspaceId: 1, chatJid: 1, status: 1 });

export type WhatsAppAskDoc = mongoose.InferSchemaType<typeof WhatsAppAskSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppAsk =
  (mongoose.models.WhatsAppAsk as mongoose.Model<WhatsAppAskDoc>) ||
  mongoose.model<WhatsAppAskDoc>("WhatsAppAsk", WhatsAppAskSchema);
