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
    /** Pedidos à Mia da conferência de faturas que já entraram numa mensagem da fila do WhatsApp (texto do aviso e mensagem). */
    invoiceAsks: {
      type: [{ message: { type: String, required: true }, outboxId: { type: Schema.Types.ObjectId, ref: "WhatsAppOutbox", required: true } }],
      default: [],
    },
    /**
     * Pacotes por encomenda na PrimeFlow (taxas a dobrar), refeito no máximo de 6 em 6 horas pela ponte.
     * Só números de encomenda e lojas, sem dados de clientes.
     */
    parcels: {
      at: { type: Date, default: null },
      from: { type: String, default: "" },
      complete: { type: Boolean, default: true },
      orders: { type: Number, default: 0 },
      packages: { type: Number, default: 0 },
      split: {
        type: [{ _id: false, order: String, store: String, packages: Number, avoidable: Boolean, paidDays: [String] }],
        default: [],
      },
    },
    /** Partes da PrimeFlow que repetem um artigo já enviado (reship-watch.ts), refeito no máximo de 6 em 6 horas pela ponte. */
    reships: {
      at: { type: Date, default: null },
      complete: { type: Boolean, default: true },
      items: { type: [{ _id: false, store: String, order: String, number: String, amount: Number, paid: Boolean, at: String }], default: [] },
    },
    /** Disputas da PrimeFlow à espera de resposta nossa, refeito no máximo de hora a hora pela ponte. */
    disputes: {
      at: { type: Date, default: null },
      items: { type: [{ _id: false, id: String, number: String, store: String, since: String }], default: [] },
    },
    /** Estado na PrimeFlow das encomendas citadas nos pedidos à Mia por enviar (mia-review.ts), refeito no máximo de meia em meia hora. */
    asksTracking: {
      startedAt: { type: Date, default: null },
      at: { type: Date, default: null },
      failed: { type: [String], default: [] },
      items: {
        type: [{ _id: false, store: String, order: String, parts: [{ _id: false, number: String, state: String, before: String, changedAt: Date }] }],
        default: [],
      },
    },
  },
  { timestamps: true, collection: "cs_mia_coverage" },
);

export type CsMiaCoverageDoc = mongoose.InferSchemaType<typeof CsMiaCoverageSchema> & { _id: mongoose.Types.ObjectId };

export const CsMiaCoverage =
  (mongoose.models.CsMiaCoverage as mongoose.Model<CsMiaCoverageDoc>) ||
  mongoose.model<CsMiaCoverageDoc>("CsMiaCoverage", CsMiaCoverageSchema);
