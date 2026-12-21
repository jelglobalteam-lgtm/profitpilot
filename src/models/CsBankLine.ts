import mongoose, { Schema } from "mongoose";

/** Movimentos do extrato do banco enviado pelo Emanuel (uma vez por mês, pelo WhatsApp). Servem para conferir recargas e faturas pagas. */
const CsBankLineSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** Dia + valor + moeda + descrição (resumo): o mesmo movimento em dois extratos guarda-se uma vez. */
    key: { type: String, required: true },
    date: { type: String, required: true },
    amount: { type: Number, required: true },
    currency: { type: String, default: "USD" },
    description: { type: String, default: "" },
    /** Ficheiro de onde veio. */
    source: { type: String, default: "" },
  },
  { timestamps: true, collection: "cs_bank_lines" },
);
CsBankLineSchema.index({ workspaceId: 1, key: 1 }, { unique: true });

export type CsBankLineDoc = mongoose.InferSchemaType<typeof CsBankLineSchema> & { _id: mongoose.Types.ObjectId };

export const CsBankLine =
  (mongoose.models.CsBankLine as mongoose.Model<CsBankLineDoc>) ||
  mongoose.model<CsBankLineDoc>("CsBankLine", CsBankLineSchema);
