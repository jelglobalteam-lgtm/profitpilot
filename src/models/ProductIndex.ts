import mongoose, { Schema } from "mongoose";

/** Índice leve do catálogo de cada loja, só para encontrar o mesmo produto noutra loja. */
const ProductIndexSchema = new Schema(
  {
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    productId: { type: String, required: true },
    title: { type: String, default: "" },
    jel: { type: String, default: null },
    imageKeys: { type: [String], default: [] },
    variants: { type: Number, default: 0 },
    sku: { type: String, default: null },
    imageUrl: { type: String, default: null },
    /** Leitura a que pertence: os que ficarem com uma leitura antiga já não existem na loja. */
    run: { type: String, required: true },
  },
  { timestamps: true, collection: "product_index" },
);

ProductIndexSchema.index({ storeId: 1, productId: 1 }, { unique: true });
ProductIndexSchema.index({ jel: 1 });
ProductIndexSchema.index({ imageKeys: 1 });
ProductIndexSchema.index({ title: 1 });
ProductIndexSchema.index({ sku: 1 });

export type ProductIndexDoc = mongoose.InferSchemaType<typeof ProductIndexSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const ProductIndex =
  (mongoose.models.ProductIndex as mongoose.Model<ProductIndexDoc>) ||
  mongoose.model<ProductIndexDoc>("ProductIndex", ProductIndexSchema);
