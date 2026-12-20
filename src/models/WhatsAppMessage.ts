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
    /** Documentos: o texto fica em whatsapp_documents (uma linha por ficheiro; num zip, por ficheiro útil). */
    docStatus: { type: String, enum: ["", "lido", "sem_texto", "erro"], default: "" },
    docParts: { type: Number, default: 0 },
    /** Partes úteis que o anexo tem (num zip, cada ficheiro útil). Se docParts < docTotal, a ponte completa-o. */
    docTotal: { type: Number },
    /** Vezes que se pediu ao telemóvel para reenviar o documento (máx. 3). */
    docTries: { type: Number, default: 0 },
    /**
     * Referência cifrada ao ficheiro no WhatsApp (chave e caminho do anexo, sem o conteúdo),
     * para a ponte o voltar a descarregar sem o reenviar. Não sai nas consultas normais.
     */
    mediaRef: { type: String, default: "", select: false },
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
