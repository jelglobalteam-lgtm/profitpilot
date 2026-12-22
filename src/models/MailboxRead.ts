import mongoose, { Schema } from "mongoose";

/**
 * Última vez que as rotinas leram cada caixa de email das lojas (mail_list ou mail_search pelo conector).
 * Serve só para o Atendimento mostrar quando os emails foram lidos de facto.
 */
const MailboxReadSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true, index: true },
    address: { type: String, required: true },
    storeName: { type: String, default: "" },
    readAt: { type: Date, required: true },
  },
  { timestamps: false, collection: "mailbox_reads" },
);

MailboxReadSchema.index({ workspaceId: 1, address: 1 }, { unique: true });

export type MailboxReadDoc = mongoose.InferSchemaType<typeof MailboxReadSchema> & { _id: mongoose.Types.ObjectId };

export const MailboxRead =
  (mongoose.models.MailboxRead as mongoose.Model<MailboxReadDoc>) ||
  mongoose.model<MailboxReadDoc>("MailboxRead", MailboxReadSchema);
