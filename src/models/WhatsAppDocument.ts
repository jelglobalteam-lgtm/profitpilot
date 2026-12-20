import mongoose, { Schema } from "mongoose";

/**
 * Texto de um documento recebido no WhatsApp, ou de cada ficheiro útil dentro de um zip
 * (ex.: _chat.txt e PDFs de faturas de uma conversa exportada). Só o texto, cifrado.
 */
const WhatsAppDocumentSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    chatJid: { type: String, required: true },
    msgId: { type: String, required: true },
    /** Nome do ficheiro dentro do zip; vazio quando o documento não é um zip. */
    part: { type: String, default: "" },
    fileName: { type: String, default: "" },
    status: { type: String, enum: ["lido", "sem_texto", "erro"], required: true },
    /** Texto cifrado (AES-256-GCM). */
    text: { type: String, default: "" },
    textLength: { type: Number, default: 0 },
    sha256: { type: String, default: "" },
    size: { type: Number, default: 0 },
    at: { type: Date, required: true },
    receivedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false, collection: "whatsapp_documents" },
);

WhatsAppDocumentSchema.index({ workspaceId: 1, chatJid: 1, msgId: 1, part: 1 }, { unique: true });
WhatsAppDocumentSchema.index({ workspaceId: 1, at: -1 });

export type WhatsAppDocumentDoc = mongoose.InferSchemaType<typeof WhatsAppDocumentSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppDocument =
  (mongoose.models.WhatsAppDocument as mongoose.Model<WhatsAppDocumentDoc>) ||
  mongoose.model<WhatsAppDocumentDoc>("WhatsAppDocument", WhatsAppDocumentSchema);
