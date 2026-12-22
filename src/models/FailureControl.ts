import mongoose, { Schema } from "mongoose";

/** Último resultado do controlo de falhas (um documento por espaço de trabalho). Ver src/lib/failure-checks-core.ts. */
const FailureControlSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, unique: true },
    ranAt: { type: Date, default: null },
    items: {
      type: [new Schema({ key: String, check: String, ref: String, store: String, since: Date, firstSeenAt: Date }, { _id: false })],
      default: [],
    },
    resolved: { type: [new Schema({ key: String, check: String, ref: String, at: Date }, { _id: false })], default: [] },
    /** Falhas que o Chefe verificou e pôs de lado, com o motivo; voltam ao fim de 14 dias. */
    dismissed: { type: [new Schema({ key: String, reason: String, at: Date }, { _id: false })], default: [] },
    readErrors: { type: [new Schema({ source: String, error: String }, { _id: false })], default: [] },
    gaps: { type: [new Schema({ from: Date, to: Date }, { _id: false })], default: [] },
  },
  { timestamps: true, collection: "failure_control" },
);

export type FailureControlDoc = mongoose.InferSchemaType<typeof FailureControlSchema> & { _id: mongoose.Types.ObjectId };

export const FailureControl =
  (mongoose.models.FailureControl as mongoose.Model<FailureControlDoc>) ||
  mongoose.model<FailureControlDoc>("FailureControl", FailureControlSchema);
