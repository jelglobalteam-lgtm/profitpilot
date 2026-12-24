import mongoose, { Schema } from "mongoose";

const OperationTaskSchema = new Schema(
  {
    workspaceId: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    /** null = tarefa ao nível do workspace */
    storeId: {
      type: Schema.Types.ObjectId,
      ref: "Store",
      default: null,
      index: true,
    },
    title: { type: String, required: true, trim: true },
    description: { type: String, trim: true, default: "" },
    status: {
      type: String,
      enum: ["todo", "doing", "done"],
      default: "todo",
      index: true,
    },
    /** Ordenação dentro da coluna (menor = mais acima). */
    position: { type: Number, default: 0 },
    /** Lembrete / prazo (opcional). */
    dueDate: { type: Date, default: null },
    /** Responsável (membro activo do workspace). */
    assigneeId: {
      type: Schema.Types.ObjectId,
      ref: "User",
      default: null,
      index: true,
    },
    /** Responsável sem conta (pessoa da equipa em TaskPerson). */
    assigneePersonId: {
      type: Schema.Types.ObjectId,
      ref: "TaskPerson",
      default: null,
    },
    /** Prioridade, como no Jira. */
    priority: {
      type: String,
      enum: ["low", "medium", "high", "urgent"],
      default: "medium",
    },
    /** Número sequencial no workspace (chave TAR-12). */
    number: { type: Number, default: null },
    deletedAt: { type: Date, default: null },
    createdBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    /** "montagem" = automática; "whatsapp" = pedida num grupo do WhatsApp; só estas recebem lembretes no grupo da equipa. */
    source: { type: String, default: "" },
    /** Origem de uma tarefa automática (ex.: «montagem|<id da pasta>»), para não a criar duas vezes e a fechar sozinha. */
    ref: { type: String, default: "" },
    /** Quem a pediu no WhatsApp (nome como aparece no grupo). */
    requestedByName: { type: String, default: "" },
    /** Dia de Lisboa (AAAA-MM-DD) do último lembrete no WhatsApp (um por dia, no máximo). */
    lastReminderDay: { type: String, default: "" },
  },
  { timestamps: true },
);

OperationTaskSchema.index({ workspaceId: 1, storeId: 1, status: 1, position: 1 });
OperationTaskSchema.index({ workspaceId: 1, assigneeId: 1, status: 1 });

export type OperationTaskDoc = mongoose.InferSchemaType<
  typeof OperationTaskSchema
> & {
  _id: mongoose.Types.ObjectId;
};

export const OperationTask =
  (mongoose.models.OperationTask as mongoose.Model<OperationTaskDoc>) ||
  mongoose.model<OperationTaskDoc>("OperationTask", OperationTaskSchema);
