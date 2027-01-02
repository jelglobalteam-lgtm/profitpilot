import mongoose, { Schema } from "mongoose";

/**
 * Montagem de uma coleção (ex. AC035) a partir de coleções e produtos de
 * concorrentes: links de origem, correspondência com os produtos importados
 * pelo Poky na loja principal, e réplica traduzida para outras lojas.
 */

const SourceProductSchema = new Schema(
  {
    key: { type: String, required: true },
    sourceId: { type: String, default: "" },
    handle: { type: String, default: "" },
    title: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    imageHash: { type: String, default: null },
    price: { type: Number, default: 0 },
    /** Prefixo de língua na loja de origem («/en»), quando é preciso. */
    prefix: { type: String, default: "" },
  },
  { _id: false },
);

const SourceLinkSchema = new Schema(
  {
    url: { type: String, required: true },
    kind: { type: String, enum: ["collection", "product"], required: true },
    domain: { type: String, required: true },
    handle: { type: String, required: true },
    /** Nome da coleção na loja de origem (só para links de coleção). */
    title: { type: String, default: "" },
    products: { type: [SourceProductSchema], default: [] },
    fetchedAt: { type: Date, default: null },
    error: { type: String, default: "" },
  },
  { _id: true },
);

const MatchSchema = new Schema(
  {
    sourceKey: { type: String, required: true },
    productId: { type: String, required: true },
    method: { type: String, default: "image" },
  },
  { _id: false },
);

/** Produto da loja principal, pela ordem final (já com etiqueta e código JEL). */
const PlanItemSchema = new Schema(
  {
    productId: { type: String, required: true },
    jel: { type: String, default: "" },
    title: { type: String, default: "" },
    handle: { type: String, default: "" },
    imageUrl: { type: String, default: "" },
    price: { type: Number, default: 0 },
    sourceKey: { type: String, default: "" },
    method: { type: String, default: "" },
  },
  { _id: false },
);

const TargetSchema = new Schema(
  {
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    /**
     * pending: escolhida, ainda não preparada
     * awaiting_translation: à espera da tradução (pedir ao Claude)
     * translated: tradução recebida, pronta a aplicar
     * applying: a criar produtos/coleção (por lotes)
     * applied: concluída
     * error: falhou (ver lastError)
     */
    status: {
      type: String,
      enum: ["pending", "awaiting_translation", "translated", "applying", "applied", "error"],
      default: "pending",
    },
    /** Tradução por código JEL (produtos) + coleção. */
    translation: { type: Schema.Types.Mixed, default: null },
    collectionId: { type: String, default: "" },
    /** IDs dos produtos nesta loja, por código JEL. */
    productIds: { type: Schema.Types.Mixed, default: {} },
    lastError: { type: String, default: "" },
    appliedAt: { type: Date, default: null },
  },
  { _id: false },
);

/** Sim final e publicação de uma coleção com aprovação. */
const PublicationSchema = new Schema(
  {
    status: { type: String, enum: ["a_publicar", "falhou", "publicada"], required: true },
    at: { type: Date, required: true },
    by: { type: Schema.Types.ObjectId, ref: "User", required: true },
    byName: { type: String, default: "" },
    digest: { type: String, required: true },
    seal: { type: String, required: true },
    error: { type: String, default: "" },
    lockedUntil: { type: Date, default: null },
    pageUrl: { type: String, default: "" },
  },
  { _id: false },
);

const CollectionBuildSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    /** Etiqueta da coleção, definida pelo utilizador (ex. AC035). */
    tag: { type: String, required: true, trim: true },
    title: { type: String, required: true, trim: true },
    /** Etiqueta extra (opcional) posta em todos os produtos importados. */
    productTag: { type: String, default: "", trim: true },
    /** Loja principal (onde o Poky importa). */
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true },
    notes: { type: String, default: "" },
    sources: { type: [SourceLinkSchema], default: [] },
    matches: { type: [MatchSchema], default: [] },
    plan: { type: [PlanItemSchema], default: [] },
    matchedAt: { type: Date, default: null },
    collectionId: { type: String, default: "" },
    appliedAt: { type: Date, default: null },
    targets: { type: [TargetSchema], default: [] },
    /** Criativos aprovados (OK, prontos a carregar): ficam bloqueados até reabrir. */
    creativesOkAt: { type: Date, default: null },
    /* Importação direta: a app cria os produtos nas lojas (sem Poky). */
    /** Lojas escolhidas além da loja principal (que é sempre a base). */
    importStoreIds: { type: [Schema.Types.ObjectId], default: [] },
    importStoresChosen: { type: Boolean, default: false },
    /** Link da coleção que já existe na loja (opcional). */
    ownCollectionUrl: { type: String, default: "" },
    importCollectionTag: { type: String, default: "" },
    importCollectionTitle: { type: String, default: "" },
    importCollectionId: { type: String, default: "" },
    /** Título da coleção por loja (escrito pelo Claude). */
    importCollectionTitles: { type: Schema.Types.Mixed, default: null },
    /** Links já verificados na loja base (para não verificar outra vez). */
    importCheckedKeys: { type: String, default: "" },
    /** Um por produto de origem: estado, código JEL, textos por loja e IDs criados. */
    importItems: { type: [Schema.Types.Mixed], default: [] },
    /** Língua, moeda e estilo de cada loja (para o Claude do chat escrever os textos). */
    importStoreInfo: { type: Schema.Types.Mixed, default: null },
    importedAt: { type: Date, default: null },
    /** Product page escolhida por loja (ID da loja → sufixo; "" = Default product). Sem entrada = automático. */
    importTemplates: { type: Schema.Types.Mixed, default: null },
    /** Link público da coleção criada em cada loja (ID da loja → URL). */
    importCollectionUrls: { type: Schema.Types.Mixed, default: null },
    /**
     * De onde veio o pedido: { kind: "whatsapp", chatJid, msgId, at, sender, text }
     * (link enviado no grupo «Chefe JEL»). null = criada na app.
     */
    origin: { type: Schema.Types.Mixed, default: null },
    /** Resumo do que a importação vai fazer, mostrado antes de começar (ver import-checks ImportPlan). */
    importPlan: { type: Schema.Types.Mixed, default: null },
    /** Quando o resumo foi confirmado. Com resumo e sem confirmação, a importação não arranca. */
    importConfirmedAt: { type: Date, default: null },
    /** Importação a correr sem o navegador: { until, startedAt, message, phase, more }. */
    importRun: { type: Schema.Types.Mixed, default: null },
    /** Relatório das alterações feitas e da verificação contra as regras (ver import-report). */
    importReport: { type: Schema.Types.Mixed, default: null },
    /** Validação do Emanuel: { status: "ok" | "changes", note, at, by }. null = por validar. */
    importReview: { type: Schema.Types.Mixed, default: null },
    /** Veio de uma sugestão aprovada: produtos em rascunho até ao sim final (ver collection-flow). As outras pastas não mudam. */
    approvalFlow: { type: Boolean, default: false },
    /** Importada a partir das sugestões aprovadas: sem fotografias do fornecedor, o rascunho leva as da origem. */
    importSourcePhotos: { type: Boolean, default: false },
    /** «Found by Claude» e a origem. Só na app. */
    flowTags: { type: [String], default: [] },
    publication: { type: PublicationSchema, default: null },
    /** Títulos e textos de anúncio propostos por um assistente: { headlines, descriptions, at }. Quem envia pode mudá-los. */
    adTexts: { type: Schema.Types.Mixed, default: null },
    /** Conferência dos rascunhos pelo Claude: { result: "passa" | "rever", note, digest, at }. Só avisa. */
    draftCheck: { type: Schema.Types.Mixed, default: null },
    /** Marcada à mão como publicada (anúncios no ar). */
    publishedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "collection_builds" },
);

// A etiqueta pode repetir-se: várias pastas (ex.: AC035 em lotes) com a mesma etiqueta.
CollectionBuildSchema.index({ workspaceId: 1, tag: 1 });

export type CollectionBuildDoc = mongoose.InferSchemaType<typeof CollectionBuildSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const CollectionBuild =
  (mongoose.models.CollectionBuild as mongoose.Model<CollectionBuildDoc>) ||
  mongoose.model<CollectionBuildDoc>("CollectionBuild", CollectionBuildSchema);
