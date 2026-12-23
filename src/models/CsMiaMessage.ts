import mongoose, { Schema } from "mongoose";
import { MiaAskedSchema } from "@/models/MiaAsked";

const CsMiaMessageSchema = new Schema(
  {
    workspaceId: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    /** pergunta = Emanuel → Mia; pedido = resposta/pedido recebido da Mia. */
    direction: { type: String, enum: ["pergunta", "pedido"], required: true },
    status: {
      type: String,
      enum: ["rascunho", "enviada", "respondida"],
      default: "rascunho",
    },
    caseId: { type: Schema.Types.ObjectId, ref: "CsCase", default: null },
    textPt: { type: String, default: "" },
    textEn: { type: String, default: "" },
    reply: { type: String, default: "" },
    followUp: { type: String, default: "" },
    /** Vezes que seguiu para a Mia (1.º envio e lembretes); ao 3.º deixa de entrar na mensagem junta (ficheiro 22). */
    sentCount: { type: Number, default: 0 },
    /** Respostas importadas da conversa: false até o Emanuel as rever. */
    reviewed: { type: Boolean, default: true },
    /**
     * Pedido ligado pela importação a uma resposta da Mia só pelo número da encomenda: false até uma rotina
     * ler o conteúdo. Uma resposta intermédia ("vamos verificar") devolve o pedido a "enviada" (ficheiro 09).
     */
    replyReviewed: { type: Boolean, default: null },
    /** Comparação com o que já se escreveu à mão no grupo (mia-asked.ts). result: "ja_perguntado" | "em_parte" | "reposto" | "". */
    asked: { type: MiaAskedSchema, default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "cs_mia_messages" },
);

CsMiaMessageSchema.index({ workspaceId: 1, direction: 1, createdAt: -1 });

export type CsMiaMessageDoc = mongoose.InferSchemaType<
  typeof CsMiaMessageSchema
> & { _id: mongoose.Types.ObjectId; createdAt: Date };

export const CsMiaMessage =
  (mongoose.models.CsMiaMessage as mongoose.Model<CsMiaMessageDoc>) ||
  mongoose.model<CsMiaMessageDoc>("CsMiaMessage", CsMiaMessageSchema);
