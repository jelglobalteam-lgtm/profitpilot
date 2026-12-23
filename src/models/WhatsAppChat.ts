import mongoose, { Schema } from "mongoose";

/** Nome de cada grupo ou conversa do número da JEL, como a ponte o vê. */
const WhatsAppChatSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    jid: { type: String, required: true },
    name: { type: String, default: "" },
    isGroup: { type: Boolean, default: false },
    /** Participantes, só do grupo da PrimeFlow: o endereço que serve para os mencionar e o número. */
    members: [{ jid: { type: String, required: true }, phone: { type: String, default: "" }, _id: false }],
    updatedAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false, collection: "whatsapp_chats" },
);

WhatsAppChatSchema.index({ workspaceId: 1, jid: 1 }, { unique: true });

export type WhatsAppChatDoc = mongoose.InferSchemaType<typeof WhatsAppChatSchema> & { _id: mongoose.Types.ObjectId };

export const WhatsAppChat =
  (mongoose.models.WhatsAppChat as mongoose.Model<WhatsAppChatDoc>) ||
  mongoose.model<WhatsAppChatDoc>("WhatsAppChat", WhatsAppChatSchema);
