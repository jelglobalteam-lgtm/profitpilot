import "server-only";
import mongoose from "mongoose";
import type { EventRow } from "@/lib/automation-launch";
import type { LaunchEvent } from "@/lib/automation-launch-core";
import { miaTeamJids } from "@/lib/mia-asked";
import { ASKED_LATE_MS } from "@/lib/mia-asked-core";
import { CONTROL_STALE_MS } from "@/lib/failure-checks-core";
import { heldLaunchAt, miaLaunchAt, miaToHandle, type MiaPending } from "@/lib/mia-launch-core";
import { FailureControl } from "@/models/FailureControl";
import { MiaRuleCheck } from "@/models/MiaRuleCheck";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Mais antigas do que isto não lançam nada, mesmo depois de uma paragem longa. */
const LOOK_BACK_MS = 7 * 86_400_000;

/** Mensagens da Mia que chegaram depois de `from` e que nenhuma tarefa deu ainda por tratadas. null = os grupos não estão ligados. */
async function unhandled(from: Date): Promise<{ workspaceId: mongoose.Types.ObjectId; lastReadAt: Date | null; pending: MiaPending[] } | null> {
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid teamChatJid lastReadAt").lean();
  // Sem o grupo da equipa não se sabe quem é do nosso lado.
  if (!b?.miaChatJid || !b.teamChatJid) return null;
  const [team, read] = await Promise.all([
    miaTeamJids(b.workspaceId, b.teamChatJid),
    WhatsAppMessage.find({ workspaceId: b.workspaceId, chatJid: b.miaChatJid, fromMe: { $ne: true }, receivedAt: { $gt: from } }).select("msgId receivedAt senderJid kind text").lean(),
  ]);
  const hers = miaToHandle(read.filter((m) => !team.includes(m.senderJid ?? "")).map((m) => ({ id: m.msgId, seenAt: m.receivedAt ?? from, kind: m.kind ?? "texto", text: String(m.text ?? "") })));
  // Está tratada quando ficou gravada a comparação com as nossas regras.
  const done = new Set(hers.length ? await MiaRuleCheck.distinct("msgId", { workspaceId: b.workspaceId, msgId: { $in: hers.map((m) => m.id) } }) : []);
  return { workspaceId: b.workspaceId, lastReadAt: b.lastReadAt ?? null, pending: hers.filter((m) => !done.has(m.id)) };
}

/** Quando chegou cada mensagem da Mia ainda por tratar. */
export async function miaUnhandled(from: Date): Promise<Date[]> {
  return ((await unhandled(from))?.pending ?? []).map((m) => m.seenAt);
}

/** Quando chegou cada recado de outra rotina por fechar. */
const handoffsAt = async (workspaceId: mongoose.Types.ObjectId): Promise<Date[]> =>
  (await mongoose.connection.db!.collection("agent_handoffs").find({ workspaceId, to: "mensagens_mia", doneAt: null }).project<{ _id: unknown }>({ _id: 1 }).toArray()).map((h) => (h._id instanceof mongoose.Types.ObjectId ? h._id.getTimestamp() : new Date()));

/** Quando fez 1 h cada mensagem nossa segurada, pela última lista do controlo de falhas, que se refaz a cada leitura. */
async function heldDue(workspaceId: mongoose.Types.ObjectId, now: Date): Promise<Date[]> {
  const d = await FailureControl.findOne({ workspaceId }).select("ranAt items dismissed").lean();
  if (!d?.ranAt || now.getTime() - d.ranAt.getTime() > CONTROL_STALE_MS) return [];
  const aside = new Set((d.dismissed ?? []).map((x) => x.key));
  return (d.items ?? []).flatMap((i) => (i.check === "mia_por_conferir" && i.since && !aside.has(i.key) ? [new Date(i.since.getTime() + ASKED_LATE_MS)] : []));
}

/**
 * O arranque que as mensagens da Mia pedem agora, ou "tratado" se outra tarefa já tratou o de um arranque falhado.
 * Corre a cada pedido da ponte e a cada aviso do Shopify: lê só as mensagens dos últimos dias.
 */
export async function miaLaunchEvent(row: EventRow, now: Date): Promise<LaunchEvent | "tratado" | null> {
  if (!row.enabledAt) return null;
  const found = await unhandled(new Date(Math.max(row.enabledAt.getTime(), now.getTime() - LOOK_BACK_MS)));
  if (!found) return null;
  const state = { ...row, lastReadAt: found.lastReadAt };
  const held = heldLaunchAt((await Promise.all([heldDue(found.workspaceId, now), handoffsAt(found.workspaceId)])).flat(), found.pending, state, now);
  if (!found.pending.length && !held) return row.unsure ? "tratado" : null;
  return miaLaunchAt(found.pending, state, now) ?? held;
}
