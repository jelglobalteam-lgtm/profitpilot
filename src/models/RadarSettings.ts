import mongoose, { Schema } from "mongoose";

/** Definições do Radar de Anúncios, uma por espaço de trabalho. */
const RadarSettingsSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, unique: true },
    /** Pesquisas à segunda e à quinta. O botão «Pesquisar agora» funciona sempre. */
    enabled: { type: Boolean, default: false },
    countries: { type: [String], default: undefined },
    /** Custo por mil pessoas, para estimar o gasto. */
    cpmEur: { type: Number, min: 1, max: 100, default: null },
    /** Nomes ou domínios a deixar de fora. */
    ignored: { type: [String], default: undefined },
    /** Filtros em uso. Sem o campo, os de origem; lista vazia, nenhum. */
    filters: { type: [new Schema({ key: { type: String, required: true }, value: { type: Number, required: true } }, { _id: false })], default: undefined },
    /** Deixar de fora o que não parece roupa, calçado, malas ou lenços. */
    onlyClothes: { type: Boolean, default: false },
    /** Métodos por parte do link que entram na pesquisa completa. */
    methods: { type: [String], default: undefined },
    /** Máximo de sugestões por pesquisa. */
    limit: { type: Number, min: 1, max: 50, default: null },
    /** Quando se procurou cada método em cada país, para começar pelo que ficou por ver. */
    methodSeen: { type: Schema.Types.Mixed, default: undefined },
    /** Até quando a chave da Meta funciona (null = não se sabe). */
    tokenExpiresAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "radar_settings" },
);

export type RadarSettingsDoc = mongoose.InferSchemaType<typeof RadarSettingsSchema> & { _id: mongoose.Types.ObjectId };
export const RadarSettings =
  (mongoose.models.RadarSettings as mongoose.Model<RadarSettingsDoc>) ||
  mongoose.model<RadarSettingsDoc>("RadarSettings", RadarSettingsSchema);
