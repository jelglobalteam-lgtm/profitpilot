import mongoose, { Schema } from "mongoose";

/** Pormenor da página de um concorrente que alguém quer copiar numa coleção. Só existe se for assinalado. */
const PageDetailSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", required: true },
    productKey: { type: String, required: true },
    url: { type: String, required: true },
    selector: { type: String, required: true },
    label: { type: String, default: "" },
    width: { type: Number, default: 0 },
    height: { type: Number, default: 0 },
    /** Largura do ecrã em que foi visto. */
    view: { type: Number, default: 0 },
    /** A forma do bloco: medidas, cores e disposição. Sem os textos nem as fotografias da outra loja. */
    shape: { type: Schema.Types.Mixed, default: null },
    /** Captura de ecrã, quando a loja não deixa abrir a página. Só se lê quando é pedida. */
    shot: { type: Buffer, default: null, select: false },
    status: { type: String, enum: ["assinalado", "proposta", "aprovado"], default: "assinalado" },
    proposal: { type: new Schema({ html: String, css: String, note: String, assistant: String, at: Date }, { _id: false }), default: null },
    approvedAt: { type: Date, default: null },
    approvedByName: { type: String, default: "" },
    createdBy: { type: Schema.Types.ObjectId, ref: "User" },
  },
  { timestamps: true, collection: "page_details" },
);
PageDetailSchema.index({ buildId: 1, productKey: 1, selector: 1 }, { unique: true });
PageDetailSchema.index({ workspaceId: 1, status: 1, createdAt: 1 });

export type PageDetailDoc = mongoose.InferSchemaType<typeof PageDetailSchema> & { _id: mongoose.Types.ObjectId };
export const PageDetail = (mongoose.models.PageDetail as mongoose.Model<PageDetailDoc>) || mongoose.model<PageDetailDoc>("PageDetail", PageDetailSchema);
