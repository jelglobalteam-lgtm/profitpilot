import mongoose, { Schema } from "mongoose";

const CsEventSchema = new Schema(
  {
    workspaceId: {
      type: Schema.Types.ObjectId,
      ref: "Workspace",
      required: true,
      index: true,
    },
    caseId: { type: Schema.Types.ObjectId, ref: "CsCase", index: true },
    type: { type: String, required: true },
    note: { type: String, default: "" },
    /** Texto rejeitado, ou antes e depois da edição (src/lib/cs-reply-edit.ts). Vazio nos outros eventos. */
    reply: {
      type: new Schema(
        {
          replyBefore: { type: String, default: "" },
          replyPtBefore: { type: String, default: "" },
          replyAfter: { type: String, default: "" },
          removed: { type: [String], default: [] },
          added: { type: [String], default: [] },
        },
        { _id: false },
      ),
      default: null,
    },
    actorId: { type: Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: { createdAt: true, updatedAt: false }, collection: "cs_events" },
);

export type CsEventDoc = mongoose.InferSchemaType<typeof CsEventSchema> & {
  _id: mongoose.Types.ObjectId;
};

export const CsEvent =
  (mongoose.models.CsEvent as mongoose.Model<CsEventDoc>) ||
  mongoose.model<CsEventDoc>("CsEvent", CsEventSchema);
