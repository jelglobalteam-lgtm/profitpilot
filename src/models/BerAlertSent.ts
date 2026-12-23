import mongoose, { Schema } from "mongoose";

/** Produto já avisado no grupo por ter BER acima de 2: não se repete enquanto o preço e o custo forem estes. */
const BerAlertSentSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    productId: { type: String, required: true },
    price: { type: Number, required: true },
    cost: { type: Number, required: true },
    /** Mensagem em que foi avisado: se não chegou a sair, não conta. */
    outboxId: { type: Schema.Types.ObjectId, ref: "WhatsAppOutbox", required: true },
    at: { type: Date, required: true },
  },
  { collection: "ber_alerts_sent" },
);

BerAlertSentSchema.index({ workspaceId: 1, at: -1 });

export type BerAlertSentDoc = mongoose.InferSchemaType<typeof BerAlertSentSchema> & { _id: mongoose.Types.ObjectId };

export const BerAlertSent =
  (mongoose.models.BerAlertSent as mongoose.Model<BerAlertSentDoc>) ||
  mongoose.model<BerAlertSentDoc>("BerAlertSent", BerAlertSentSchema);
