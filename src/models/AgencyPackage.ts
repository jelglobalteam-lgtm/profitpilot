import mongoose, { Schema } from "mongoose";

/** O que se manda à agência: imagens, textos e página de uma coleção publicada, atrás de uma ligação privada. */
const AgencyPackageSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    title: { type: String, required: true },
    url: { type: String, required: true },
    countries: { type: [String], default: [] },
    headlines: { type: [String], default: [] },
    descriptions: { type: [String], default: [] },
    /** Cópia do que foi aprovado: trocar um criativo na Montagem não muda o que a agência vê. */
    images: { type: [new Schema({ name: String, url: String, width: Number, height: Number, contentType: String }, { _id: false })], default: [] },
    /** A ligação só se encontra pelo resumo do código. O código fica cifrado, para se poder pôr na mensagem e copiar. */
    tokenHash: { type: String, required: true },
    tokenEncrypted: { type: String, required: true },
    expiresAt: { type: Date, required: true },
    /** false = anulado. Só pode haver um ativo por coleção. */
    active: { type: Boolean, default: true },
    outboxId: { type: Schema.Types.ObjectId, ref: "WhatsAppOutbox", default: null },
    approvedAt: { type: Date, required: true },
    approvedBy: { type: Schema.Types.ObjectId, ref: "User", required: true },
    approvedByName: { type: String, default: "" },
    seal: { type: String, required: true },
    receivedAt: { type: Date, default: null },
    liveAt: { type: Date, default: null },
    warnedAt: { type: Date, default: null },
    /** Medições { d7, d14 } (results-core.ts). O que falta fica null, com o motivo em `missing`. */
    results: { type: Schema.Types.Mixed, default: null },
    /** Conclusão do Claude sobre a última medição: entra na pesquisa seguinte. */
    conclusion: { type: new Schema({ days: Number, text: String, at: Date }, { _id: false }), default: null },
  },
  { timestamps: true, collection: "agency_packages" },
);
AgencyPackageSchema.index({ tokenHash: 1 }, { unique: true });
AgencyPackageSchema.index({ buildId: 1 }, { unique: true, partialFilterExpression: { active: true } });

export type AgencyPackageDoc = mongoose.InferSchemaType<typeof AgencyPackageSchema> & { _id: mongoose.Types.ObjectId; createdAt: Date };
export const AgencyPackage = (mongoose.models.AgencyPackage as mongoose.Model<AgencyPackageDoc>) || mongoose.model<AgencyPackageDoc>("AgencyPackage", AgencyPackageSchema);
