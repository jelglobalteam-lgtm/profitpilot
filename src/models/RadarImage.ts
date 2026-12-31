import mongoose, { Schema } from "mongoose";

/**
 * Imagem de um anúncio à espera de decisão. As ligações da Meta caducam, por isso guarda-se logo a imagem;
 * só vai para os Ficheiros de uma loja quando a sugestão é aprovada, e apaga-se daqui com a decisão.
 */
const RadarImageSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    suggestionId: { type: Schema.Types.ObjectId, ref: "ResearchSuggestion", required: true, unique: true },
    bytes: { type: Buffer, required: true },
    contentType: { type: String, required: true },
    width: { type: Number, required: true },
    height: { type: Number, required: true },
  },
  { timestamps: true, collection: "radar_images" },
);

export type RadarImageDoc = mongoose.InferSchemaType<typeof RadarImageSchema> & { _id: mongoose.Types.ObjectId };
export const RadarImage = (mongoose.models.RadarImage as mongoose.Model<RadarImageDoc>) || mongoose.model<RadarImageDoc>("RadarImage", RadarImageSchema);
