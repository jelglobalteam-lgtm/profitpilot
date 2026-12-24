import mongoose, { Schema } from "mongoose";

/** Avarias em aberto do vigia das automações (automation-watch-core.ts). Um só registo, com a chave "default". */
const AutomationWatchSchema = new Schema(
  {
    key: { type: String, required: true },
    lastRunAt: { type: Date, default: null },
    open: [
      new Schema(
        {
          key: { type: String, required: true },
          label: { type: String, default: "" },
          detail: { type: String, default: "" },
          since: { type: Date, required: true },
          via: { type: String, enum: ["", "grupo", "email"], default: "" },
          back: { type: Boolean, default: false },
        },
        { _id: false },
      ),
    ],
  },
  { timestamps: true, collection: "automation_watch" },
);

AutomationWatchSchema.index({ key: 1 }, { unique: true });

export type AutomationWatchDoc = mongoose.InferSchemaType<typeof AutomationWatchSchema> & { _id: mongoose.Types.ObjectId };

export const AutomationWatch =
  (mongoose.models.AutomationWatch as mongoose.Model<AutomationWatchDoc>) ||
  mongoose.model<AutomationWatchDoc>("AutomationWatch", AutomationWatchSchema);
