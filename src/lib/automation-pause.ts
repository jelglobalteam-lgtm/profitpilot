import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { RUNNING, pauseNotice, type PauseState } from "@/lib/automation-pause-core";
import { effectivePause, outboxRoutine, routineOf } from "@/lib/automations-core";
import { AgentJob } from "@/models/AgentJob";
import { AutomationLaunch } from "@/models/AutomationLaunch";
import { AutomationPause } from "@/models/AutomationPause";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { releaseHeldMessages, type OutboxDestino } from "@/lib/whatsapp-outbox";

/** Registo do «Parar tudo». As rotinas paradas uma a uma têm cada uma o seu, com a chave da rotina. */
const ALL = "default";

/** «Parar tudo» e o estado de cada rotina, lidos de uma vez. Se a leitura falhar, lança: na dúvida, nada sai. */
export async function loadPauses(): Promise<{ all: PauseState; of: (key: string) => PauseState }> {
  await connectToDatabase();
  const rows = await AutomationPause.find({}).lean();
  const own = (key: string): PauseState => {
    const d = rows.find((r) => r.key === key);
    return d ? { paused: d.paused, pausedAt: d.pausedAt ?? null, pausedByName: d.pausedByName ?? "", resumedAt: d.resumedAt ?? null } : RUNNING;
  };
  const all = own(ALL);
  return { all, of: (key) => effectivePause(key, all, own(key)) };
}

/** Estado do «Parar tudo» ou, com uma rotina, o que vale para ela. */
export async function loadPause(routine?: string): Promise<PauseState> {
  const p = await loadPauses();
  return routine ? p.of(routine) : p.all;
}

/** Última verificação, mesmo antes de enviar ou alterar: apanha o que já ia a meio quando se carregou no botão. */
export async function assertNotPaused(routine?: string): Promise<void> {
  const s = await loadPause(routine);
  if (s.paused) throw new Error(pauseNotice(s));
}

/**
 * Os automatismos são da conta que tem o WhatsApp e as rotinas ligados. Quem está noutro espaço de trabalho
 * não vê o botão nem o aviso.
 */
export async function automationsBelongTo(workspaceId: string): Promise<boolean> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  return Boolean(b && String(b.workspaceId) === workspaceId);
}

/** Pode parar-se aqui? As tarefas do Claude sem outro botão, só quando é a app a lançá-las. */
export async function canStop(routine: string): Promise<boolean> {
  const r = routineOf(routine);
  if (!r) return false;
  if (r.stop) return true;
  await connectToDatabase();
  return Boolean(r.launchStop && (await AutomationLaunch.exists({ key: routine, enabled: true })));
}

export async function pauseAutomations(byName: string, routine?: string): Promise<void> {
  const key = routine ?? ALL;
  await connectToDatabase();
  // Os pedidos do agente ficam cancelados: ao retomar, nada recomeça sozinho. Os que uma pessoa está a fazer ficam.
  if (!routine || routine === "criativos") await AgentJob.updateMany({ status: { $in: ["em_fila", "a_trabalhar"] }, manual: false }, { $set: { status: "cancelado", error: "Cancelado ao parar os automatismos.", lockedUntil: null, finishedAt: new Date() } });
  const set = { $set: { paused: true, pausedAt: new Date(), pausedByName: byName } };
  // Carregar outra vez não muda quem parou nem quando.
  const r = await AutomationPause.updateOne({ key, paused: { $ne: true } }, set);
  if (r.matchedCount) return;
  await AutomationPause.updateOne({ key }, { $setOnInsert: set.$set }, { upsert: true });
}

/**
 * Retoma tudo, ou uma rotina. Primeiro segura o que ficou na fila do WhatsApp; se isso falhar, continua parado.
 * Sem a leitura do WhatsApp não sai mensagem nenhuma: ao retomá-la, tudo o que ficou na fila volta a pedir o sim.
 */
export async function resumeAutomations(workspaceId: string, byName: string, routine?: string): Promise<{ toApprove: number; dropped: number }> {
  if (routine && !(await canStop(routine))) throw new Error("Rotina desconhecida.");
  await connectToDatabase();
  const only = routine && routine !== "ponte" ? (destino: OutboxDestino, kind: string) => outboxRoutine(destino, kind) === routine : undefined;
  const held = await releaseHeldMessages(new mongoose.Types.ObjectId(workspaceId), only);
  await AutomationPause.updateOne({ key: routine ?? ALL }, { $set: { paused: false, resumedAt: new Date(), resumedByName: byName } });
  return held;
}
