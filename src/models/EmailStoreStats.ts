import mongoose, { Schema } from "mongoose";
import type { CheckoutDay, EmailOrder, EmailSendDay, EmailVisitDay } from "@/lib/email/flows-core";

/** Últimos 90 dias dos emails da Shopify de uma loja. Um registo por loja, trocado por inteiro em cada leitura. */
const EmailStoreStatsSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, unique: true },
    visits: { type: Schema.Types.Mixed, default: [] },
    orders: { type: Schema.Types.Mixed, default: [] },
    checkouts: { type: Schema.Types.Mixed, default: [] },
    sends: { type: Schema.Types.Mixed, default: [] },
    /** Só os envios falharam: o resto foi lido. */
    sendsError: { type: String, default: "" },
    readAt: { type: Date, default: null },
    /** A última tentativa falhou: o que está guardado é de `readAt`. */
    error: { type: String, default: "" },
  },
  { timestamps: true, collection: "email_store_stats" },
);

export type EmailStoreStatsDoc = Omit<mongoose.InferSchemaType<typeof EmailStoreStatsSchema>, "visits" | "orders" | "checkouts" | "sends"> & {
  _id: mongoose.Types.ObjectId;
  visits: EmailVisitDay[];
  orders: EmailOrder[];
  checkouts: CheckoutDay[];
  /** Falta nos registos de antes de haver envios. */
  sends?: EmailSendDay[];
};

export const EmailStoreStats =
  (mongoose.models.EmailStoreStats as mongoose.Model<EmailStoreStatsDoc>) || mongoose.model<EmailStoreStatsDoc>("EmailStoreStats", EmailStoreStatsSchema as unknown as Schema<EmailStoreStatsDoc>);
