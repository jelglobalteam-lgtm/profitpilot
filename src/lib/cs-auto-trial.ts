import "server-only";
import mongoose from "mongoose";
import { trialResult, trialViews, type TrialResult, type TrialRow, type TrialStep, type TrialView } from "@/lib/cs-auto-trial-core";
import type { TemplateCountField } from "@/lib/cs-template-count";
import { connectToDatabase } from "@/lib/db";
import { trialCase } from "@/lib/mail/case-send";
import { loadStores, storeGql } from "@/lib/store-gql";
import { CsAutoTrial } from "@/models/CsAutoTrial";
import { CsEvent } from "@/models/CsEvent";

/** O caso tal como está na base, antes de a decisão se gravar. */
export const caseSnapshot = (id: mongoose.Types.ObjectId) =>
  mongoose.connection.db!.collection("cs_cases").findOne({ _id: id });

/**
 * Regista o ensaio de uma decisão. Corre depois da resposta ao ecrã e nunca lança: se uma ligação falhar, não fica
 * registo, porque um motivo inventado estragava a conta.
 */
export async function recordTrial(
  snapshot: Record<string, unknown>,
  d: { decision: string; counted: TemplateCountField | null; at: Date },
): Promise<void> {
  try {
    await connectToDatabase();
    const trial = await trialCase(snapshot, storeGql(await loadStores()), d.at);
    if (!trial) return;
    const key = { caseId: snapshot._id as mongoose.Types.ObjectId, decidedAt: d.at };
    await CsAutoTrial.updateOne(
      key,
      {
        $set: {
          workspaceId: snapshot.workspaceId as mongoose.Types.ObjectId,
          orderNumber: typeof snapshot.orderNumber === "string" ? snapshot.orderNumber : "",
          templateNumber: trial.templateNumber,
          result: trialResult(d.decision, d.counted),
          wouldSend: trial.blocks.length === 0,
          blocks: trial.blocks,
        },
      },
      { upsert: true },
    );
    // As leituras demoram: se entretanto a decisão foi revertida, o registo sai (a reversão grava o evento antes de apagar).
    const reverted = await CsEvent.exists({ caseId: key.caseId, type: "decisao:revertida", createdAt: { $gt: d.at } });
    if (reverted) await dropTrial(key.caseId, d.at);
  } catch (e) {
    console.error("[ensaio do envio automático]", e instanceof Error ? e.message : e);
  }
}

/** Uma decisão revertida deixa de contar. */
export async function dropTrial(caseId: mongoose.Types.ObjectId, decidedAt: Date | null | undefined): Promise<void> {
  if (decidedAt) await CsAutoTrial.deleteOne({ caseId, decidedAt });
}

export async function loadTrials(workspaceId: mongoose.Types.ObjectId): Promise<Map<number, TrialView>> {
  const docs = await CsAutoTrial.find({ workspaceId }).sort({ decidedAt: -1 }).limit(1000).lean();
  return trialViews(
    docs.map((d): TrialRow => ({
      templateNumber: d.templateNumber,
      orderNumber: d.orderNumber ?? "",
      decidedAt: d.decidedAt,
      result: d.result as TrialResult,
      wouldSend: d.wouldSend,
      blocks: (d.blocks ?? []).map((b) => ({ step: b.step as TrialStep, why: b.why ?? "" })),
    })),
  );
}
