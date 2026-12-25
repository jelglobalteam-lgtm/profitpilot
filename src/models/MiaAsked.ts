import { Schema } from "mongoose";

/** Resultado de comparar um pedido à Mia com o que já se escreveu à mão no grupo. Usado em cs_mia_messages e whatsapp_outbox. */
export const MiaAskedSchema = new Schema(
  {
    /** Até que mensagem nossa do grupo foi conferido, quando, por quem e com que texto. */
    until: { type: Date, default: null },
    at: { type: Date, default: null },
    by: { type: String, default: "" },
    hash: { type: String, default: "" },
    result: { type: String, enum: ["", "ja_perguntado", "em_parte", "corrigido", "retirado", "respondido", "reposto"], default: "" },
    reason: { type: String, default: "" },
    /** A mensagem do grupo que já o perguntava. */
    group: {
      type: new Schema({ msgId: { type: String, default: "" }, at: Date, from: { type: String, default: "" }, text: { type: String, default: "" } }, { _id: false }),
      default: null,
    },
    /** O que deixou passar um pedido com travão (mia-proof-core.ts): prova das imagens abertas ou libertação com motivo. */
    proof: {
      type: new Schema({ hash: { type: String, default: "" }, kinds: [{ type: String }], note: { type: String, default: "" }, by: { type: String, default: "" }, at: Date }, { _id: false }),
      default: null,
    },
    /** Campos como estavam, para se poder repor. */
    before: { type: Schema.Types.Mixed, default: null },
  },
  { _id: false },
);
