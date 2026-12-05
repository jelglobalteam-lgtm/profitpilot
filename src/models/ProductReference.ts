import mongoose, { Schema } from "mongoose";

/**
 * Referência de produto colada na Montagem (ideias de produtos a usar).
 * O ficheiro fica nos Ficheiros da loja (Shopify); aqui só os metadados.
 * new: por usar · used: já foi utilizada · discarded: posta de parte
 */
const ProductReferenceSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, index: true },
    state: { type: String, enum: ["new", "used", "discarded"], default: "new" },
    note: { type: String, default: "" },
    originalName: { type: String, default: "" },
    contentType: { type: String, default: "image/jpeg" },
    size: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    fileId: { type: String, required: true },
    url: { type: String, default: "" },
    usedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "product_references" },
);

ProductReferenceSchema.index({ workspaceId: 1, storeId: 1, createdAt: -1 });

export type ProductReferenceDoc = mongoose.InferSchemaType<typeof ProductReferenceSchema> & {
  _id: mongoose.Types.ObjectId;
  createdAt: Date;
};

export const ProductReference =
  (mongoose.models.ProductReference as mongoose.Model<ProductReferenceDoc>) ||
  mongoose.model<ProductReferenceDoc>("ProductReference", ProductReferenceSchema);
