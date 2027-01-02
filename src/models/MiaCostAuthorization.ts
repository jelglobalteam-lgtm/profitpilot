import mongoose, { Schema } from "mongoose";

/**
 * Registo de cada custo da Mia autorizado na app: o quê, quanto, quando e com que pagamento do cliente.
 * A conta da app é partilhada: `accountId` diz em que conta foi, não quem foi.
 */
const MiaCostAuthorizationSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    /** Pedido em cs_mia_messages e o texto que se autorizou. */
    miaMessageId: { type: Schema.Types.ObjectId, ref: "CsMiaMessage", required: true },
    text: { type: String, required: true },
    store: { type: String, required: true },
    order: { type: String, required: true },
    what: { type: String, default: "" },
    maxEur: { type: Number, required: true },
    payment: {
      type: new Schema({ id: String, name: String, amount: Number, at: Date }, { _id: false }),
      required: true,
    },
    accountId: { type: Schema.Types.ObjectId, ref: "User", required: true },
    accountRole: { type: String, default: "" },
    sharedAccount: { type: Boolean, default: true },
    at: { type: Date, required: true },
    /** Encomenda do Shopify em que o cliente pagou. Só existe enquanto a autorização vale: o índice único impede uma segunda. */
    paymentKey: { type: String },
    /** Porque deixou de valer, sem nada ter seguido para a Mia. */
    releasedAt: { type: Date, default: null },
    releasedWhy: { type: String, default: "" },
  },
  { timestamps: true, collection: "mia_cost_authorizations" },
);

MiaCostAuthorizationSchema.index({ paymentKey: 1 }, { unique: true, partialFilterExpression: { paymentKey: { $type: "string" } } });
MiaCostAuthorizationSchema.index({ workspaceId: 1, at: -1 });

export type MiaCostAuthorizationDoc = mongoose.InferSchemaType<typeof MiaCostAuthorizationSchema> & { _id: mongoose.Types.ObjectId };

export const MiaCostAuthorization =
  (mongoose.models.MiaCostAuthorization as mongoose.Model<MiaCostAuthorizationDoc>) ||
  mongoose.model<MiaCostAuthorizationDoc>("MiaCostAuthorization", MiaCostAuthorizationSchema);
