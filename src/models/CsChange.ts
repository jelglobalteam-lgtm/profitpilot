import mongoose, { Schema } from "mongoose";

/**
 * Alterações que as rotinas (ou o Claude numa conversa) fazem no Shopify e na PrimeFlow:
 * troca de artigo numa encomenda por pagar, morada ajustada, encomenda provisória da troca de tamanho.
 * Cada uma é conferida pela rotina chefe, que marca o resultado em status e validation.
 * Regras: ficheiro 22 do projeto, secção "Registo de alterações e validação pelo chefe".
 */
const CsChangeSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** Chave da loja na app (rivasylt-it, essenza-vera, ...). */
    store: { type: String, default: "" },
    /** Código Shopify da loja (7ff85d-50, ...). */
    shop: { type: String, default: "" },
    orderName: { type: String, default: "" },
    caseId: { type: Schema.Types.ObjectId, ref: "CsCase", default: null },
    /** artigo | morada | encomenda_provisoria | outro */
    kind: { type: String, default: "outro" },
    /** Uma frase com o de e o para. */
    summary: { type: String, default: "" },
    /** Estado antes e depois (artigo, variante, preço, partes da PrimeFlow, morada, total). */
    before: { type: Schema.Types.Mixed, default: null },
    after: { type: Schema.Types.Mixed, default: null },
    /** Passos feitos, cada um com a hora. */
    steps: { type: [String], default: [] },
    doneBy: { type: String, default: "" },
    doneAt: { type: Date, default: null },
    /** em_curso | por_validar | em_espera | validada | problema | resolvida */
    status: { type: String, default: "por_validar" },
    validation: {
      checkedAt: { type: Date, default: null },
      attempts: { type: Number, default: 0 },
      checks: { type: [String], default: [] },
      note: { type: String, default: "" },
    },
    /** Só pela app, quando o Emanuel dá um problema por resolvido. */
    resolvedAt: { type: Date, default: null },
    resolvedNote: { type: String, default: "" },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "cs_changes" },
);

export type CsChangeDoc = mongoose.InferSchemaType<typeof CsChangeSchema> & { _id: mongoose.Types.ObjectId };

export const CsChange =
  (mongoose.models.CsChange as mongoose.Model<CsChangeDoc>) || mongoose.model<CsChangeDoc>("CsChange", CsChangeSchema);
