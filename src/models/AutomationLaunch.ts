import mongoose, { Schema } from "mongoose";
import { LAUNCH_STATES } from "@/lib/automation-launch-core";

/** Tarefas do Claude lançadas pela app: uma por rotina. A chave é encriptada, como as do cofre de acessos. */
const AutomationLaunchSchema = new Schema(
  {
    /** Rotina (automations-core.ts). */
    key: { type: String, required: true },
    url: { type: String, required: true },
    tokenEncrypted: { type: String, required: true },
    enabled: { type: Boolean, required: true, default: false },
    enabledAt: { type: Date, default: null },
    lastSlot: { type: Date, default: null },
    state: { type: String, enum: LAUNCH_STATES, default: "ok" },
    claimedAt: { type: Date, default: null },
    nextTryAt: { type: Date, default: null },
    lastLaunchAt: { type: Date, default: null },
    /** Última hora em que a app viu que não havia trabalho e não a lançou. */
    quietAt: { type: Date, default: null },
    /** Só na tarefa da RivaSylt: último saldo da PrimeFlow lido pela app, para saber quanto desceu. */
    balance: { type: new Schema({ value: Number, low: Boolean, at: Date }, { _id: false }), default: null },
    /** Só na tarefa das mensagens da Mia: arranques repetidos pelas mesmas mensagens. */
    retries: { type: Number, default: 0 },
    error: { type: String, default: "" },
    updatedByName: { type: String, default: "" },
  },
  { timestamps: true, collection: "automation_launch" },
);

AutomationLaunchSchema.index({ key: 1 }, { unique: true });
AutomationLaunchSchema.index({ url: 1 }, { unique: true });

export type AutomationLaunchDoc = mongoose.InferSchemaType<typeof AutomationLaunchSchema> & { _id: mongoose.Types.ObjectId };

export const AutomationLaunch =
  (mongoose.models.AutomationLaunch as mongoose.Model<AutomationLaunchDoc>) ||
  mongoose.model<AutomationLaunchDoc>("AutomationLaunch", AutomationLaunchSchema);
