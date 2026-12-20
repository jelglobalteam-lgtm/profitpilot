import mongoose, { Schema } from "mongoose";

/** Até que momento a conversa do WhatsApp com a Mia já foi lida (um documento por workspace). */
const CsMiaCoverageSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, unique: true },
    coveredFrom: { type: Date, default: null },
    coveredUntil: { type: Date, default: null },
    /** Última mensagem da conversa que a rotina da RivaSylt já leu e interpretou (ponto 2h do ficheiro 22). */
    interpretedUntil: { type: Date, default: null },
    /** Última vez que a ponte WhatsApp entregou mensagens da conversa com a Mia (vazio = só importação manual). */
    bridgeReadAt: { type: Date, default: null },
    /** Avisos de faturas cujo pedido ao fornecedor o Emanuel já enviou ("Já enviei"), pelo texto do aviso. */
    sentInvoiceAsks: { type: [String], default: [] },
  },
  { timestamps: true, collection: "cs_mia_coverage" },
);

export type CsMiaCoverageDoc = mongoose.InferSchemaType<typeof CsMiaCoverageSchema> & { _id: mongoose.Types.ObjectId };

export const CsMiaCoverage =
  (mongoose.models.CsMiaCoverage as mongoose.Model<CsMiaCoverageDoc>) ||
  mongoose.model<CsMiaCoverageDoc>("CsMiaCoverage", CsMiaCoverageSchema);
