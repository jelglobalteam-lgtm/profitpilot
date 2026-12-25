import mongoose, { Schema } from "mongoose";

/**
 * Que imagens de uma cotação da PrimeFlow foram mostradas ao Claude. É a prova de que se viu se há tabela de medidas
 * antes de a pedir à Mia (mia-proof-core.ts). Só o servidor a escreve; nunca guarda a imagem. Dura um mês.
 */
const PrimeflowImageViewSchema = new Schema(
  {
    productId: { type: Number, required: true },
    at: { type: Date, required: true },
    /** Chaves das imagens mostradas (conversation-images.ts). Vazio = a conversa não tinha nenhuma. */
    shown: [{ type: String }],
  },
  { collection: "primeflow_image_views", versionKey: false },
);

PrimeflowImageViewSchema.index({ productId: 1, at: -1 });
PrimeflowImageViewSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 86_400 });

type PrimeflowImageViewDoc = mongoose.InferSchemaType<typeof PrimeflowImageViewSchema>;

export const PrimeflowImageView =
  (mongoose.models.PrimeflowImageView as mongoose.Model<PrimeflowImageViewDoc>) ||
  mongoose.model<PrimeflowImageViewDoc>("PrimeflowImageView", PrimeflowImageViewSchema);
