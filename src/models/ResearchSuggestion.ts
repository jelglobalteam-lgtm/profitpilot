import mongoose, { Schema } from "mongoose";

/** Peça ou coleção que o Claude encontrou e que espera o sim de quem aprova coleções. */
const ResearchSuggestionSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    source: { type: String, enum: ["radar", "concorrente"], required: true },
    runId: { type: Schema.Types.ObjectId, ref: "ResearchRun", default: null },
    tags: { type: [String], default: [] },
    /** Anúncio na Meta (só no radar). */
    adId: { type: String, default: null },
    /** A mesma peça da mesma página, para não voltar com outro número de anúncio. */
    piece: { type: String, required: true },
    pageId: { type: String, default: "" },
    pageName: { type: String, default: "" },
    domain: { type: String, default: "" },
    title: { type: String, default: "" },
    body: { type: String, default: "" },
    country: { type: String, default: "" },
    adStart: { type: String, default: "" },
    adStop: { type: String, default: null },
    reach: { type: Number, default: null },
    days: { type: Number, default: 0 },
    perDay: { type: Number, default: 0 },
    versions: { type: Number, default: 1 },
    spendEur: { type: Number, default: null },
    formula: { type: String, default: "" },
    /** Como se encontrou: serve para comparar os métodos mais tarde. */
    method: { type: String, default: "" },
    /** Países pesquisados onde o mesmo anúncio apareceu. */
    countries: { type: [String], default: [] },
    /** Visitas da loja por mês, nos métodos que não são da Meta. */
    visits: { type: Number, default: null },
    readings: { type: [new Schema({ at: Date, reach: Number }, { _id: false })], default: [] },
    /** Conferência do Claude: é roupa e não é repetido. */
    check: {
      type: new Schema({ status: { type: String, enum: ["por_conferir", "passa", "rever"], default: "por_conferir" }, note: { type: String, default: "" }, at: { type: Date, default: null } }, { _id: false }),
      default: () => ({ status: "por_conferir" }),
    },
    /** Juntos por quem aprova: a imagem fica nos Ficheiros da loja. */
    storeId: { type: Schema.Types.ObjectId, ref: "Store", default: null },
    storeLink: { type: String, default: "" },
    kind: { type: String, enum: ["collection", "product", "page", ""], default: "" },
    image: {
      type: new Schema({ fileId: String, url: String, width: Number, height: Number, size: Number, contentType: String, name: String }, { _id: false }),
      default: null,
    },
    /** Junto sozinho a partir do anúncio. A imagem espera em `radar_images` até haver loja. */
    auto: {
      type: new Schema(
        {
          done: { type: Boolean, default: false },
          tries: { type: Number, default: 0 },
          link: { type: Boolean, default: false },
          note: { type: String, default: "" },
          image: { type: new Schema({ width: Number, height: Number, sourceUrl: String }, { _id: false }), default: null },
          /** Miniatura de poucos KB, já pronta a mostrar: a lista não faz um pedido por imagem. */
          thumb: { type: String, default: "" },
        },
        { _id: false },
      ),
      default: () => ({}),
    },
    status: { type: String, enum: ["por_aprovar", "guardada", "aprovada", "rejeitada"], default: "por_aprovar" },
    decision: {
      type: new Schema({ mode: { type: String, enum: ["refazer", "tal_como_esta", "rejeitar"] }, reason: { type: String, default: "" }, note: { type: String, default: "" }, at: Date, by: { type: Schema.Types.ObjectId, ref: "User" }, byName: String }, { _id: false }),
      default: null,
    },
    seal: { type: String, default: "" },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", default: null },
  },
  { timestamps: true, collection: "radar_suggestions" },
);
ResearchSuggestionSchema.index({ workspaceId: 1, adId: 1 }, { unique: true, partialFilterExpression: { adId: { $type: "string" } } });
ResearchSuggestionSchema.index({ workspaceId: 1, piece: 1 }, { unique: true });
ResearchSuggestionSchema.index({ workspaceId: 1, status: 1, spendEur: -1 });

export type ResearchSuggestionDoc = mongoose.InferSchemaType<typeof ResearchSuggestionSchema> & { _id: mongoose.Types.ObjectId };
export const ResearchSuggestion =
  (mongoose.models.ResearchSuggestion as mongoose.Model<ResearchSuggestionDoc>) ||
  mongoose.model<ResearchSuggestionDoc>("ResearchSuggestion", ResearchSuggestionSchema);
