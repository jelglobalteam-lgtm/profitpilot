import mongoose, { Schema } from "mongoose";

/**
 * Criativo ou imagem de referência de uma montagem de coleção. O ficheiro
 * fica nos Ficheiros da loja principal (Shopify); aqui só os metadados.
 */
const CollectionBuildAssetSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", required: true, index: true },
    kind: { type: String, enum: ["creative", "reference"], required: true },
    /** candidate: por escolher · chosen: entre os 20 · discarded: posto de parte */
    state: { type: String, enum: ["candidate", "chosen", "discarded"], default: "candidate" },
    bestSeller: { type: Boolean, default: false },
    /** Validado no WinningHunter: o criativo teve um gasto superior a 1000 €. */
    winningHunter: { type: Boolean, default: false },
    /** Etiquetas da origem, como «Radar de Anúncios (+1000€)». Só na app. */
    tags: { type: [String], default: [] },
    suggestionId: { type: Schema.Types.ObjectId, ref: "ResearchSuggestion", default: null },
    /** Pedido de criativos de onde veio. */
    jobId: { type: Schema.Types.ObjectId, ref: "AgentJob", default: null },
    /** Correção: a primeira imagem da série. */
    rootAssetId: { type: Schema.Types.ObjectId, ref: "CollectionBuildAsset", default: null },
    /** Conferência do Claude com as fotografias do fornecedor. "" = não se confere. */
    check: { type: String, enum: ["", "por_conferir", "passa", "rever"], default: "" },
    checkNote: { type: String, default: "" },
    note: { type: String, default: "" },
    originalName: { type: String, default: "" },
    contentType: { type: String, default: "image/jpeg" },
    size: { type: Number, default: 0 },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    fileId: { type: String, required: true },
    url: { type: String, default: "" },
    /** Ficheiros que esta imagem já teve antes de ser substituída (continuam nos Ficheiros da loja). */
    previousFiles: { type: [Schema.Types.Mixed], default: [] },
    position: { type: Number, default: 0 },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "collection_build_assets" },
);

CollectionBuildAssetSchema.index({ buildId: 1, kind: 1, position: 1 });

export type CollectionBuildAssetDoc = mongoose.InferSchemaType<typeof CollectionBuildAssetSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const CollectionBuildAsset =
  (mongoose.models.CollectionBuildAsset as mongoose.Model<CollectionBuildAssetDoc>) ||
  mongoose.model<CollectionBuildAssetDoc>("CollectionBuildAsset", CollectionBuildAssetSchema);
