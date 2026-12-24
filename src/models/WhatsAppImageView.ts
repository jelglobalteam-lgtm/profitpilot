import mongoose, { Schema } from "mongoose";

/**
 * Cada imagem do WhatsApp aberta a pedido do Claude, para se vigiar o gasto: quando, quem pediu, porquê e o tamanho.
 * Nunca o conteúdo da imagem nem quem a enviou. Guarda um ano.
 */
const WhatsAppImageViewSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    messageId: { type: Schema.Types.ObjectId, ref: "WhatsAppMessage", required: true },
    at: { type: Date, required: true },
    group: { type: String, default: "" },
    /** Conversa ou rotina que pediu, como ela se identificou. */
    requestedBy: { type: String, required: true },
    reason: { type: String, default: "" },
    ok: { type: Boolean, required: true },
    error: { type: String, default: "" },
    bytes: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    tokens: { type: Number, default: 0 },
  },
  { collection: "whatsapp_image_views", versionKey: false },
);

WhatsAppImageViewSchema.index({ workspaceId: 1, at: -1 });
WhatsAppImageViewSchema.index({ at: 1 }, { expireAfterSeconds: 365 * 86_400 });

export type WhatsAppImageViewDoc = mongoose.InferSchemaType<typeof WhatsAppImageViewSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppImageView =
  (mongoose.models.WhatsAppImageView as mongoose.Model<WhatsAppImageViewDoc>) ||
  mongoose.model<WhatsAppImageViewDoc>("WhatsAppImageView", WhatsAppImageViewSchema);
