import mongoose, { Schema } from "mongoose";

const VariantSchema = new Schema(
  {
    id: { type: String, required: true },
    price: { type: Number, required: true },
    compareAt: { type: Number, default: null },
  },
  { _id: false },
);

/** Alteração de preço feita em «Preços pela regra», com os valores anteriores para poder repor. */
const PriceChangeSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    productId: { type: String, required: true },
    title: { type: String, default: "" },
    currency: { type: String, default: "EUR" },
    from: { type: Number, required: true },
    to: { type: Number, required: true },
    cost: { type: Number, default: null },
    euFee: { type: Number, default: 0 },
    before: { type: [VariantSchema], default: [] },
    changedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    /** A escrita na Shopify ainda não terminou. */
    pending: { type: Boolean, default: false },
    revertedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "price_changes" },
);

PriceChangeSchema.index({ workspaceId: 1, createdAt: -1 });
PriceChangeSchema.index({ storeId: 1, productId: 1 });

export type PriceChangeDoc = mongoose.InferSchemaType<typeof PriceChangeSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export const PriceChange =
  (mongoose.models.PriceChange as mongoose.Model<PriceChangeDoc>) ||
  mongoose.model<PriceChangeDoc>("PriceChange", PriceChangeSchema);
