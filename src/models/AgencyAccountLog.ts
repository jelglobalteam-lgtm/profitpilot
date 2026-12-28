import mongoose, { Schema } from "mongoose";
import type { AccountChange, CompareCampaign } from "@/lib/agency/compare-core";

/** Última leitura do histórico da conta Google de uma loja, para comparar com as regras da app. Um registo por loja. */
const AgencyAccountLogSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, unique: true },
    /** Primeiro e último dia comparados, no fuso da conta. */
    from: { type: String, default: "" },
    today: { type: String, default: "" },
    changes: { type: Schema.Types.Mixed, default: [] },
    campaigns: { type: Schema.Types.Mixed, default: [] },
    readAt: { type: Date, default: null },
    /** A última tentativa falhou: o que está guardado é de `readAt`. */
    error: { type: String, default: "" },
  },
  { timestamps: true, collection: "agency_account_logs" },
);

export type AgencyAccountLogDoc = Omit<mongoose.InferSchemaType<typeof AgencyAccountLogSchema>, "changes" | "campaigns"> & {
  _id: mongoose.Types.ObjectId;
  changes: AccountChange[];
  campaigns: CompareCampaign[];
};

export const AgencyAccountLog =
  (mongoose.models.AgencyAccountLog as mongoose.Model<AgencyAccountLogDoc>) || mongoose.model<AgencyAccountLogDoc>("AgencyAccountLog", AgencyAccountLogSchema as unknown as Schema<AgencyAccountLogDoc>);
