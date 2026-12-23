import mongoose, { Schema } from "mongoose";

/**
 * Registo do que cada automatismo fez (página Automações): só números e o nome do passo, sem dados de clientes.
 * Guarda 30 dias. Os emails, reembolsos e mensagens não estão aqui: contam-se pelos próprios registos.
 */
const AutomationRunSchema = new Schema(
  {
    key: { type: String, required: true },
    /** Identifica a execução: gravar duas vezes a mesma não a conta duas vezes. */
    runId: { type: String, required: true },
    at: { type: Date, required: true },
    ok: { type: Number, default: 0 },
    failed: { type: Number, default: 0 },
    note: { type: String, default: "" },
    error: { type: String, default: "" },
  },
  { collection: "automation_runs", versionKey: false },
);

AutomationRunSchema.index({ key: 1, runId: 1 }, { unique: true });
AutomationRunSchema.index({ key: 1, at: -1 });
AutomationRunSchema.index({ at: 1 }, { expireAfterSeconds: 30 * 86_400 });

export type AutomationRunDoc = mongoose.InferSchemaType<typeof AutomationRunSchema> & { _id: mongoose.Types.ObjectId };

export const AutomationRun =
  (mongoose.models.AutomationRun as mongoose.Model<AutomationRunDoc>) ||
  mongoose.model<AutomationRunDoc>("AutomationRun", AutomationRunSchema);
