import mongoose, { Schema } from "mongoose";

/**
 * Botões «Parar» dos automatismos. A chave "default" é o «Parar tudo»; as outras são rotinas paradas uma a uma
 * (automations-core.ts). Valem para toda a app, porque o conector das rotinas e a ponte do WhatsApp também são
 * únicos. Sem registo, está ligado.
 */
const AutomationPauseSchema = new Schema(
  {
    key: { type: String, required: true, default: "default" },
    paused: { type: Boolean, required: true, default: false },
    pausedAt: { type: Date, default: null },
    pausedByName: { type: String, default: "" },
    /** Última vez que se retomou: o que foi aprovado antes disto volta a ser verificado antes de sair. */
    resumedAt: { type: Date, default: null },
    resumedByName: { type: String, default: "" },
  },
  { timestamps: true, collection: "automation_pause" },
);

AutomationPauseSchema.index({ key: 1 }, { unique: true });

export type AutomationPauseDoc = mongoose.InferSchemaType<typeof AutomationPauseSchema> & { _id: mongoose.Types.ObjectId };

export const AutomationPause =
  (mongoose.models.AutomationPause as mongoose.Model<AutomationPauseDoc>) ||
  mongoose.model<AutomationPauseDoc>("AutomationPause", AutomationPauseSchema);
