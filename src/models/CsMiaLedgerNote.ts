import mongoose, { Schema } from "mongoose";

/**
 * Mensagens de saldo da Mia ("All left ... = €X") e recargas que ela diz ter creditado ("N＄=X€"),
 * com a conta refeita pela app. O que a Mia escreve é uma afirmação: a app confere a conta.
 */
const CsMiaLedgerNoteSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** Chave da mensagem de origem (conversa + mensagem, ou ficheiro + posição na exportação). */
    sourceKey: { type: String, required: true },
    at: { type: Date, required: true },
    expr: { type: String, default: "" },
    stated: { type: Number, default: null },
    computed: { type: Number, default: null },
    deposits: { type: [{ usd: Number, eur: Number, times: Number, _id: false }], default: [] },
  },
  { timestamps: true, collection: "cs_mia_ledger_notes" },
);
CsMiaLedgerNoteSchema.index({ workspaceId: 1, sourceKey: 1 }, { unique: true });

export type CsMiaLedgerNoteDoc = mongoose.InferSchemaType<typeof CsMiaLedgerNoteSchema> & { _id: mongoose.Types.ObjectId };

export const CsMiaLedgerNote =
  (mongoose.models.CsMiaLedgerNote as mongoose.Model<CsMiaLedgerNoteDoc>) ||
  mongoose.model<CsMiaLedgerNoteDoc>("CsMiaLedgerNote", CsMiaLedgerNoteSchema);
