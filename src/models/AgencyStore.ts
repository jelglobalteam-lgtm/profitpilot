import mongoose, { Schema } from "mongoose";
import { AGENCY_MODES, AGENCY_STATES } from "@/lib/agency/states";

/** Última leitura de uma campanha no Google, com a decisão desse dia. */
const SeenCampaignSchema = new Schema(
  {
    id: { type: String, required: true },
    name: { type: String, default: "" },
    status: { type: String, enum: ["ENABLED", "PAUSED"], required: true },
    budget: { type: Number, default: null },
    budgetResource: { type: String, default: "" },
    sharedBudget: { type: Boolean, default: false },
    lastChange: { type: new Schema({ dateKey: String, kind: { type: String, enum: ["raise", "cut", "seen"] } }, { _id: false }), default: null },
    /** Pausada pela Agência por causa do estado da loja: volta a ser proposta quando a loja reabrir. */
    pausedByState: { type: Boolean, default: false },
    action: { type: String, default: "hold" },
    reason: { type: String, default: "" },
  },
  { _id: false },
);

/** Loja na área Agência. Sem registo, a loja está desligada: nada se lê nem se decide. */
const AgencyStoreSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, unique: true },
    mode: { type: String, enum: AGENCY_MODES, default: "off" },
    state: { type: String, enum: AGENCY_STATES, default: "maintain" },
    stateSince: { type: Date, default: null },
    stateBy: { type: String, default: "" },
    stateNote: { type: String, default: "" },
    history: { type: [new Schema({ at: Date, by: String, text: String, note: String }, { _id: false })], default: [] },
    /** ROAS mínimo da loja. Os orçamentos e tetos são por dia, na moeda da conta Google. */
    breakeven: { type: Number, default: null },
    startBudget: { type: Number, default: 20 },
    campaignCap: { type: Number, default: null },
    storeCap: { type: Number, default: null },
    /** Prova de que foi a app a gravar o modo, o estado e os tetos (seal.ts). */
    settingsSeal: { type: String, default: "" },
    suspended: { type: Boolean, default: false },
    /** Passo da recuperação: 0 alterações, 1 revisão, 2 recurso enviado, 3 resposta do Google. */
    suspendedStep: { type: Number, default: 0 },
    businessName: { type: String, default: "" },
    logoUrl: { type: String, default: "" },
    countries: { type: [String], default: [] },
    competitors: { type: [new Schema({ name: String, url: String }, { _id: false })], default: [] },
    currency: { type: String, default: "" },
    timeZone: { type: String, default: "" },
    campaigns: { type: [SeenCampaignSchema], default: [] },
    checkedAt: { type: Date, default: null },
    checkError: { type: String, default: "" },
    /** Uma passagem de cada vez por loja. */
    runningUntil: { type: Date, default: null },
  },
  { timestamps: true, collection: "agency_stores" },
);

export type AgencyStoreDoc = mongoose.InferSchemaType<typeof AgencyStoreSchema> & { _id: mongoose.Types.ObjectId };

export const AgencyStore =
  (mongoose.models.AgencyStore as mongoose.Model<AgencyStoreDoc>) || mongoose.model<AgencyStoreDoc>("AgencyStore", AgencyStoreSchema);
