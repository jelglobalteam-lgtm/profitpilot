import mongoose, { Schema } from "mongoose";

/**
 * Pontos a avaliar pelo Emanuel e pelo Claude para ajustar as rotinas ou a app
 * (por exemplo: a Mia pede que alteremos nós na PrimeFlow). Escritos pelas rotinas e pelo Claude;
 * o Emanuel copia-os e avalia-os ponto a ponto numa conversa.
 */
const CsReviewItemSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** rotina | app | regra | outro */
    area: { type: String, default: "rotina" },
    title: { type: String, required: true },
    /** O que aconteceu e porque pode ser preciso mudar. */
    detail: { type: String, default: "" },
    /** Proposta de quem registou (rotina ou Claude). */
    proposal: { type: String, default: "" },
    /** Onde se viu: encomenda, caso, mensagem da Mia. */
    source: { type: String, default: "" },
    store: { type: String, default: "" },
    /** Quem registou: rotina RivaSylt, rotina diária, Claude, Emanuel. */
    createdBy: { type: String, default: "" },
    /** por_avaliar | decidido | descartado */
    status: { type: String, default: "por_avaliar", index: true },
    /** Decisão tomada na avaliação. */
    decision: { type: String, default: "" },
    decidedAt: { type: Date, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "cs_review_items" },
);

export type CsReviewItemDoc = mongoose.InferSchemaType<typeof CsReviewItemSchema> & { _id: mongoose.Types.ObjectId };

export const CsReviewItem =
  (mongoose.models.CsReviewItem as mongoose.Model<CsReviewItemDoc>) ||
  mongoose.model<CsReviewItemDoc>("CsReviewItem", CsReviewItemSchema);
