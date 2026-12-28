import mongoose, { Schema } from "mongoose";

export const DELIVERY_STATUSES = ["draft", "scheduled", "launching", "published", "failed", "unconfirmed"] as const;
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Uma coleção entregue para anúncio. As imagens são as escolhidas na Montagem: aqui só fica a ligação. */
const AgencyDeliverySchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    storeId: { type: Schema.Types.ObjectId, ref: "Store", required: true, index: true },
    buildId: { type: Schema.Types.ObjectId, ref: "CollectionBuild", default: null },
    name: { type: String, required: true, trim: true },
    url: { type: String, default: "", trim: true },
    countries: { type: [String], default: [] },
    headlines: { type: [String], default: [] },
    descriptions: { type: [String], default: [] },
    publishOn: { type: String, default: "" },
    status: { type: String, enum: DELIVERY_STATUSES, default: "draft" },
    /** Orçamento e imagens no momento da aprovação: se mudarem depois, o selo deixa de bater certo. */
    budget: { type: Number, default: null },
    fileIds: { type: [String], default: [] },
    approvedAt: { type: Date, default: null },
    approvedBy: { type: String, default: "" },
    seal: { type: String, default: "" },
    campaignId: { type: String, default: "" },
    publishedAt: { type: Date, default: null },
    error: { type: String, default: "" },
    createdBy: { type: String, default: "" },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "agency_deliveries" },
);

export type AgencyDeliveryDoc = mongoose.InferSchemaType<typeof AgencyDeliverySchema> & { _id: mongoose.Types.ObjectId; createdAt: Date; updatedAt: Date };

export const AgencyDelivery =
  (mongoose.models.AgencyDelivery as mongoose.Model<AgencyDeliveryDoc>) || mongoose.model<AgencyDeliveryDoc>("AgencyDelivery", AgencyDeliverySchema);
