import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { RUNNING, pauseNotice, type PauseState } from "@/lib/automation-pause-core";
import { AutomationPause } from "@/models/AutomationPause";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { releaseHeldMessages } from "@/lib/whatsapp-outbox";

/** Estado do botão «Parar tudo». Se a leitura falhar, lança: na dúvida, nada sai. */
export async function loadPause(): Promise<PauseState> {
  await connectToDatabase();
  const d = await AutomationPause.findOne({ key: "default" }).lean();
  if (!d) return RUNNING;
  return { paused: d.paused, pausedAt: d.pausedAt ?? null, pausedByName: d.pausedByName ?? "", resumedAt: d.resumedAt ?? null };
}

/** Última verificação, mesmo antes de enviar ou alterar: apanha o que já ia a meio quando se carregou no botão. */
export async function assertNotPaused(): Promise<void> {
  const s = await loadPause();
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

export async function pauseAutomations(byName: string): Promise<void> {
  await connectToDatabase();
  const set = { $set: { paused: true, pausedAt: new Date(), pausedByName: byName } };
  // Carregar outra vez não muda quem parou nem quando.
  const r = await AutomationPause.updateOne({ key: "default", paused: { $ne: true } }, set);
  if (r.matchedCount) return;
  await AutomationPause.updateOne({ key: "default" }, { $setOnInsert: set.$set }, { upsert: true });
}

/** Retoma. Primeiro segura o que ficou na fila do WhatsApp; se isso falhar, continua tudo parado. */
export async function resumeAutomations(workspaceId: string, byName: string): Promise<{ toApprove: number; dropped: number }> {
  await connectToDatabase();
  const held = await releaseHeldMessages(new mongoose.Types.ObjectId(workspaceId));
  await AutomationPause.updateOne({ key: "default" }, { $set: { paused: false, resumedAt: new Date(), resumedByName: byName } });
  return held;
}
