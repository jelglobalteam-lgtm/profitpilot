import "server-only";
import type mongoose from "mongoose";
import { keepsStatusWhenMiaAsked, miaAskedEntry } from "@/lib/cs-mia-sent-core";
import { CsCase, type CsCaseDoc } from "@/models/CsCase";

type Id = mongoose.Types.ObjectId;

/** Regista no caso que o pedido seguiu para a Mia e, se nada estiver por enviar ao cliente, passa-o a aguardar o fornecedor. */
export async function markCaseAskedMia(workspaceId: Id, caseId: Id, at: Date, how = ""): Promise<void> {
  // O estado só muda se o caso continuar como foi lido: uma aprovação dada neste instante não pode ficar presa.
  for (let i = 0; i < 3; i++) {
    const c = await CsCase.findOne({ _id: caseId, workspaceId })
      .select("status decision decidedAt proposedReply decisionQuestion sendState timeline.n updatedAt")
      .lean<CsCaseDoc | null>();
    if (!c) return;
    const keeps = keepsStatusWhenMiaAsked(c);
    const r = await CsCase.updateOne(
      { _id: caseId, workspaceId, status: c.status, decision: c.decision ?? null, updatedAt: c.updatedAt ?? null },
      {
        ...(keeps ? {} : { $set: { status: "a_aguardar_fornecedor" } }),
        $push: { timeline: { at, n: (c.timeline ?? []).length + 1, summary: miaAskedEntry(how, keeps) } },
      },
    );
    if (r.modifiedCount) return;
  }
  // O caso está a mudar sem parar: fica só o registo, sem mexer no estado.
  await CsCase.updateOne({ _id: caseId, workspaceId }, { $push: { timeline: { at, summary: miaAskedEntry(how, true) } } }, { timestamps: false });
}
