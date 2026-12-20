import mongoose, { Schema } from "mongoose";

/** Mensagem lida pela ponte WhatsApp (grupos e conversas do número da JEL). */
const WhatsAppMessageSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    chatJid: { type: String, required: true },
    msgId: { type: String, required: true },
    isGroup: { type: Boolean, default: false },
    fromMe: { type: Boolean, default: false },
    senderJid: { type: String, default: "" },
    senderName: { type: String, default: "" },
    at: { type: Date, required: true },
    /** texto, imagem, video, audio, documento, autocolante, contacto, localizacao, sondagem, outro */
    kind: { type: String, default: "texto" },
    text: { type: String, default: "" },
    fileName: { type: String, default: "" },
    mimetype: { type: String, default: "" },
    receivedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false, collection: "whatsapp_messages" },
);

WhatsAppMessageSchema.index({ workspaceId: 1, chatJid: 1, msgId: 1 }, { unique: true });
WhatsAppMessageSchema.index({ workspaceId: 1, at: -1 });
WhatsAppMessageSchema.index({ workspaceId: 1, chatJid: 1, at: -1 });

export type WhatsAppMessageDoc = mongoose.InferSchemaType<typeof WhatsAppMessageSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppMessage =
  (mongoose.models.WhatsAppMessage as mongoose.Model<WhatsAppMessageDoc>) ||
  mongoose.model<WhatsAppMessageDoc>("WhatsAppMessage", WhatsAppMessageSchema);
