import mongoose, { Schema } from "mongoose";

/** Cada pesquisa do radar: quem a pediu, o que procurou e o que encontrou. */
const ResearchRunSchema = new Schema(
  {
    workspaceId: { type: Schema.Types.ObjectId, ref: "Workspace", required: true },
    trigger: { type: String, enum: ["horario", "botao"], required: true },
    requestedBy: { type: Schema.Types.ObjectId, ref: "User", default: null },
    requestedByName: { type: String, default: "" },
    scope: {
      type: new Schema({ kind: { type: String, enum: ["tudo", "pais", "palavra", "concorrente", "metodo"], default: "tudo" }, value: { type: String, default: "" }, label: { type: String, default: "" } }, { _id: false }),
      default: () => ({ kind: "tudo" }),
    },
    /** true só enquanto corre: o índice único garante uma pesquisa de cada vez. */
    running: { type: Boolean, default: true },
    status: { type: String, enum: ["a_correr", "feita", "incompleta", "falhou"], default: "a_correr" },
    searched: { type: Number, default: 0 },
    targets: { type: Number, default: 0 },
    adsRead: { type: Number, default: 0 },
    found: { type: Number, default: 0 },
    /** Passaram nos filtros, mas não parecem roupa: mostram-se, porque o texto pode enganar. Os mais fortes, e quantos foram ao todo. */
    leftOut: { type: [new Schema({ adId: String, name: String, spendEur: Number }, { _id: false })], default: [] },
    leftOutTotal: { type: Number, default: 0 },
    error: { type: String, default: "" },
    startedAt: { type: Date, required: true },
    finishedAt: { type: Date, default: null },
  },
  { collection: "radar_runs" },
);
ResearchRunSchema.index({ workspaceId: 1 }, { unique: true, partialFilterExpression: { running: true }, name: "uma_de_cada_vez" });
ResearchRunSchema.index({ workspaceId: 1, startedAt: -1 });

export type ResearchRunDoc = mongoose.InferSchemaType<typeof ResearchRunSchema> & { _id: mongoose.Types.ObjectId };
export const ResearchRun =
  (mongoose.models.ResearchRun as mongoose.Model<ResearchRunDoc>) || mongoose.model<ResearchRunDoc>("ResearchRun", ResearchRunSchema);
