import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { toMiaView } from "@/lib/cs-data";
import { listOutbox } from "@/lib/whatsapp-outbox";
import { MIA_ASKS, planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";
import type { MiaCoverageData } from "@/lib/mia-coverage";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import type { CsMiaMessageView } from "@/lib/cs-types";

/** Até onde a conversa da Mia já foi lida e interpretada pela rotina (para não pedir o que já foi respondido). */
export async function loadMiaCoverage(workspaceId: string): Promise<MiaCoverageData> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const lastMia = await CsMiaChat.findOne({ workspaceId: wid, from: "mia" }).sort({ at: -1 }).select("at").lean<{ at: Date } | null>();
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).lean<{
    coveredUntil: Date | null;
    interpretedUntil?: Date | null;
    updatedAt?: Date;
  } | null>();
  return {
    until: cov?.coveredUntil ? cov.coveredUntil.toISOString() : null,
    importedAt: cov?.updatedAt ? cov.updatedAt.toISOString() : null,
    miaUntil: lastMia ? lastMia.at.toISOString() : null,
    interpretedUntil: cov?.interpretedUntil ? new Date(cov.interpretedUntil).toISOString() : null,
  };
}

/**
 * Tudo o que a secção "Mensagens por aprovar" da página WhatsApp precisa: os pedidos à Mia escritos
 * pelas rotinas, a fila do WhatsApp e quem pode aprovar (só o dono).
 */
export async function loadMiaPanel(user: { workspaceId: string; role: string }) {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const [docs, coverage, bridge] = await Promise.all([
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, ...MIA_ASKS })
      .sort({ createdAt: -1 })
      .limit(200)
      .lean<CsMiaMessageDoc[]>(),
    loadMiaCoverage(user.workspaceId),
    WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("mode miaChatJid sendPolicy").lean(),
  ]);
  const whatsapp = {
    available: Boolean(bridge?.miaChatJid) && bridge?.mode === "ler",
    canApprove: user.role === "owner",
    policy: bridge?.sendPolicy ?? "tudo_com_sim",
    // Todas as que ainda não saíram (nenhuma por aprovar pode ficar de fora) e as últimas já tratadas.
    outbox: bridge?.miaChatJid ? (await Promise.all([listOutbox(wid, 100, "mia", "abertas"), listOutbox(wid, 10, "mia", "fechadas")])).flat() : [],
  };
  return { messages: docs.map(toMiaView), coverage, whatsapp };
}

/** Número do contador do separador Mia: o que espera o seu sim (pedidos da mensagem junta e mensagens da fila por aprovar). */
export function miaToApprove(messages: CsMiaMessageView[], outbox: { status: string; miaMessageIds: string[] }[], now = Date.now()): number {
  const { fresh, reminders } = planMiaBatch(messages, now, queuedMiaIds(outbox));
  return fresh.length + reminders.length + outbox.filter((o) => o.status === "por_aprovar").length;
}

/** Só o número para o contador do separador Mia no Atendimento. */
export async function loadMiaPanelCount(user: { workspaceId: string; role: string }): Promise<number> {
  const { messages, whatsapp } = await loadMiaPanel(user);
  return miaToApprove(messages, whatsapp.outbox);
}
