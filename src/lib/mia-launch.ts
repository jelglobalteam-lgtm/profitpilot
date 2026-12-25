import "server-only";
import type { EventRow } from "@/lib/automation-launch";
import type { LaunchEvent } from "@/lib/automation-launch-core";
import { MIA_MAX_RETRIES, MIA_RUN_MS, miaLaunchAt, miaToHandle } from "@/lib/mia-launch-core";
import { loadRules } from "@/lib/mia-rules";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Depois disto não se repete: a tarefa dos emails da RivaSylt trata o que tiver ficado. */
const RETRY_WINDOW_MS = 2 * 3_600_000;

/**
 * O arranque que as mensagens da Mia pedem agora, ou "tratado" se outra tarefa já tratou o de um arranque falhado.
 * Corre a cada pedido da ponte e a cada aviso do Shopify: antes de ler tudo, vê se chegou alguma coisa.
 */
export async function miaLaunchEvent(row: EventRow, now: Date): Promise<LaunchEvent | "tratado" | null> {
  const from = row.lastSlot && row.enabledAt && row.lastSlot > row.enabledAt ? row.lastSlot : row.enabledAt;
  if (!from) return null;
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid teamChatJid lastReadAt").lean();
  // Sem o grupo da equipa não se sabe quem é do nosso lado.
  if (!b?.miaChatJid || !b.teamChatJid) return null;
  // A última já devia ter acabado e ainda se pode repetir: é preciso ver se gravou as mensagens.
  const since = row.lastLaunchAt ? now.getTime() - row.lastLaunchAt.getTime() : Infinity;
  const mayRetry = row.retries < MIA_MAX_RETRIES && since >= MIA_RUN_MS && since < RETRY_WINDOW_MS;
  if (!row.unsure && !mayRetry && !(await WhatsAppMessage.exists({ workspaceId: b.workspaceId, chatJid: b.miaChatJid, fromMe: { $ne: true }, receivedAt: { $gt: from } }))) return null;
  const { pending } = await loadRules(b.workspaceId, now);
  if (row.unsure && !miaToHandle(pending).length) return "tratado";
  return miaLaunchAt(pending, { lastReadAt: b.lastReadAt ?? null, lastSlot: row.lastSlot, lastLaunchAt: row.lastLaunchAt, retries: row.retries }, now);
}
