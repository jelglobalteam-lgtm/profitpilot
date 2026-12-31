import mongoose, { Schema } from "mongoose";

/** Peça de uma coleção com aprovação: cotação, custo aceite e fotografias do fornecedor. */
const BuildPieceSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", required: true },
    /** A mesma chave do produto de origem na Montagem («domínio:id»). */
    key: { type: String, required: true },
    title: { type: String, default: "" },
    link: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    price: { type: Number, default: 0 },
    quote: {
      type: new Schema(
        {
          status: { type: String, enum: ["por_pedir", "pedida", "aceite", "recusada"], default: "por_pedir" },
          /** O que o fornecedor pediu, registado pelo Claude. Só informa. */
          offeredEur: { type: Number, default: null },
          note: { type: String, default: "" },
          requestedAt: { type: Date, default: null },
          /** Custo aceite por uma pessoa. */
          costEur: { type: Number, default: null },
          at: { type: Date, default: null },
          by: { type: Schema.Types.ObjectId, ref: "User", default: null },
          byName: { type: String, default: "" },
          seal: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    photos: { type: [new Schema({ fileId: String, url: String, width: Number, height: Number, name: String, contentType: String }, { _id: true })], default: [] },
  },
  { timestamps: true, collection: "build_pieces" },
);
BuildPieceSchema.index({ buildId: 1, key: 1 }, { unique: true });
BuildPieceSchema.index({ workspaceId: 1, "quote.status": 1 });

export type BuildPieceDoc = mongoose.InferSchemaType<typeof BuildPieceSchema> & { _id: mongoose.Types.ObjectId };
export const BuildPiece =
  (mongoose.models.BuildPiece as mongoose.Model<BuildPieceDoc>) || mongoose.model<BuildPieceDoc>("BuildPiece", BuildPieceSchema);
