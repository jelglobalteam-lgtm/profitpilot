import "server-only";
import type { EventRow } from "@/lib/automation-launch";
import type { LaunchEvent } from "@/lib/automation-launch-core";
import { miaTeamJids } from "@/lib/mia-asked";
import { miaLaunchAt, miaToHandle } from "@/lib/mia-launch-core";
import { MiaRuleCheck } from "@/models/MiaRuleCheck";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Mais antigas do que isto não lançam nada, mesmo depois de uma paragem longa. */
const LOOK_BACK_MS = 7 * 86_400_000;

/**
 * O arranque que as mensagens da Mia pedem agora, ou "tratado" se outra tarefa já tratou o de um arranque falhado.
 * Corre a cada pedido da ponte e a cada aviso do Shopify: lê só as mensagens dos últimos dias.
 */
export async function miaLaunchEvent(row: EventRow, now: Date): Promise<LaunchEvent | "tratado" | null> {
  if (!row.enabledAt) return null;
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid teamChatJid lastReadAt").lean();
  // Sem o grupo da equipa não se sabe quem é do nosso lado.
  if (!b?.miaChatJid || !b.teamChatJid) return null;
  const from = new Date(Math.max(row.enabledAt.getTime(), now.getTime() - LOOK_BACK_MS));
  const [team, read] = await Promise.all([
    miaTeamJids(b.workspaceId, b.teamChatJid),
    WhatsAppMessage.find({ workspaceId: b.workspaceId, chatJid: b.miaChatJid, fromMe: { $ne: true }, receivedAt: { $gt: from } }).select("msgId receivedAt senderJid kind text").lean(),
  ]);
  const hers = miaToHandle(read.filter((m) => !team.includes(m.senderJid ?? "")).map((m) => ({ id: m.msgId, seenAt: m.receivedAt ?? from, kind: m.kind ?? "texto", text: String(m.text ?? "") })));
  // Está tratada quando ficou gravada a comparação com as nossas regras.
  const done = new Set(hers.length ? await MiaRuleCheck.distinct("msgId", { workspaceId: b.workspaceId, msgId: { $in: hers.map((m) => m.id) } }) : []);
  const pending = hers.filter((m) => !done.has(m.id));
  if (!pending.length) return row.unsure ? "tratado" : null;
  return miaLaunchAt(pending, { ...row, lastReadAt: b.lastReadAt ?? null }, now);
}
