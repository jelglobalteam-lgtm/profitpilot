import mongoose, { Schema } from "mongoose";

/**
 * Pessoa da equipa sem conta no ProfitPilot: só serve para atribuir tarefas.
 * Nas tarefas o responsável fica em OperationTask.assigneePersonId.
 */
const TaskPersonSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    name: { type: String, required: true, trim: true },
    deletedAt: { type: Date, default: null },
  },
  { timestamps: true, collection: "task_people" },
);

export type TaskPersonDoc = mongoose.InferSchemaType<typeof TaskPersonSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const TaskPerson =
  (mongoose.models.TaskPerson as mongoose.Model<TaskPersonDoc>) ||
  mongoose.model<TaskPersonDoc>("TaskPerson", TaskPersonSchema);
