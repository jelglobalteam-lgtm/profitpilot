import "server-only";
import mongoose from "mongoose";
import { loadPause, loadPauses } from "@/lib/automation-pause";
import { inboxRunOutcome, previousRun, routineOf, type InboxRun } from "@/lib/automations-core";
import { connectToDatabase } from "@/lib/db";
import { AutomationRun } from "@/models/AutomationRun";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";

type Run = { runId: string; at: Date; ok: number; failed: number; note?: string; error?: string };

/** Guarda uma execução. Nunca lança: uma falha no registo não pode travar o trabalho. */
export async function recordRun(key: string, r: Run): Promise<void> {
  try {
    await connectToDatabase();
    await AutomationRun.updateOne(
      { key, runId: r.runId },
      { $set: { at: r.at, ok: r.ok, failed: r.failed, note: (r.note ?? "").slice(0, 200), error: (r.error ?? "").slice(0, 300) } },
      { upsert: true },
    );
  } catch (e) {
    console.error("[registo de automatismos]", key, e instanceof Error ? e.message : e);
  }
}

/** Corre um trabalho com hora marcada e regista o resultado. null = a rotina está parada e não correu. */
export async function logCron<T>(key: string, run: () => Promise<T>, count: (r: T) => { ok: number; failed: number }): Promise<T | null> {
  if ((await loadPause(key)).paused) return null;
  const at = new Date();
  const runId = at.toISOString();
  try {
    const out = await run();
    await recordRun(key, { runId, at, ...count(out) });
    return out;
  } catch (e) {
    await recordRun(key, { runId, at, ok: 0, failed: 1, error: e instanceof Error ? e.message : "erro" });
    throw e;
  }
}

/** Uma tarefa do Claude pediu a lista das respostas por enviar de todas as lojas: é a prova, com a hora certa, de que os envios correram. */
export async function recordMailCheck(now: Date): Promise<void> {
  await recordRun("emails_envio", { runId: now.toISOString(), at: now, ok: 0, failed: 0 });
}

type Evidence = {
  inboxRun?: Record<string, InboxRun>;
  supplyChainRoutine?: { at?: Date | null } | null;
  bossReviewAt?: Date | null;
};

/**
 * As tarefas do Claude só deixam gravada a última execução. A cada leitura do WhatsApp guarda-se essa prova,
 * para haver histórico e números. O texto das notas não se copia.
 */
export async function snapshotClaudeRuns(workspaceId: string, now = new Date()): Promise<void> {
  try {
    await connectToDatabase();
    // Campos gravados pelas tarefas, fora do esquema do modelo: leem-se com aggregate.
    const [d] = await CsMiaCoverage.aggregate<Evidence>([
      { $match: { workspaceId: new mongoose.Types.ObjectId(workspaceId) } },
      { $project: { inboxRun: 1, supplyChainRoutine: 1, bossReviewAt: 1 } },
    ]);
    if (!d) return;
    const pauses = await loadPauses();
    for (const [store, r] of Object.entries(d.inboxRun ?? {})) {
      // Com a caixa parada, a tarefa acorda e termina: não leu nada.
      if (pauses.of(`caixa_${store}`).paused) continue;
      const o = routineOf(`caixa_${store}`) && inboxRunOutcome(r, now);
      if (o) await recordRun(`caixa_${store}`, { runId: o.at.toISOString(), at: o.at, ok: o.ok ? 1 : 0, failed: o.ok ? 0 : 1, error: o.error });
    }
    for (const [key, at] of [["supply_chain", d.supplyChainRoutine?.at], ["validacao", d.bossReviewAt]] as const) {
      if (!at) continue;
      // A tarefa pode gravar a hora mais do que uma vez: conta uma execução por hora marcada.
      const slot = previousRun(routineOf(key)!.schedule, at) ?? at;
      await recordRun(key, { runId: slot.toISOString(), at, ok: 1, failed: 0 });
    }
  } catch (e) {
    console.error("[registo de automatismos] tarefas do Claude:", e instanceof Error ? e.message : e);
  }
}
