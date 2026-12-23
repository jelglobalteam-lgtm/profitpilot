import "server-only";
import mongoose from "mongoose";
import { DEFAULT_PRIMEFLOW_GROUP_NAME, groupByName } from "@/lib/mia-chat-bridge";
import { groupPeople, type GroupPerson } from "@/lib/primeflow-group-core";
import { applyMentions } from "@/lib/task-reminders-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

type Wid = mongoose.Types.ObjectId;

/** Escolhe pelo nome o grupo da PrimeFlow. Os participantes chegam na leitura seguinte. */
export async function configurePrimeflowGroup(b: { _id: Wid; workspaceId: unknown; miaChatJid?: string | null; teamChatJid?: string | null }) {
  const chats = await WhatsAppChat.find({ workspaceId: new mongoose.Types.ObjectId(String(b.workspaceId)), isGroup: true }).select("jid name").lean();
  const jid = groupByName(chats.map((c) => ({ jid: c.jid, name: c.name ?? "" })), DEFAULT_PRIMEFLOW_GROUP_NAME);
  if (!jid || jid === b.miaChatJid || jid === b.teamChatJid) return;
  await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { primeflowChatJid: jid } });
}

/** Participantes do grupo da PrimeFlow que se podem identificar, sem os do nosso lado. */
export async function primeflowPeople(wid: Wid): Promise<GroupPerson[]> {
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("phone teamChatJid primeflowChatJid primeflowContact").lean();
  if (!b?.primeflowChatJid) return [];
  const [chat, senders, team] = await Promise.all([
    WhatsAppChat.findOne({ workspaceId: wid, jid: b.primeflowChatJid }).select("members").lean(),
    WhatsAppMessage.aggregate<{ _id: string; name: string }>([
      { $match: { workspaceId: wid, fromMe: false, senderName: { $nin: ["", null] } } },
      { $sort: { at: 1 } },
      { $group: { _id: "$senderJid", name: { $last: "$senderName" } } },
    ]),
    b.teamChatJid ? WhatsAppMessage.distinct("senderJid", { workspaceId: wid, chatJid: b.teamChatJid, fromMe: false }) : [],
  ]);
  return groupPeople(
    (chat?.members ?? []).map((m) => ({ jid: m.jid, phone: m.phone ?? "" })),
    senders.map((s) => ({ jid: s._id, name: s.name })),
    b.primeflowContact,
    [b.phone ?? "", ...team.map(String)],
  );
}

/** Troca os "@Nome" de um texto para o grupo da PrimeFlow pelas menções do WhatsApp. */
export async function resolvePrimeflowMentions(wid: Wid, text: string, names: string[]) {
  const people = (await primeflowPeople(wid)).filter((p) => p.name);
  return applyMentions(text, names, people, (name) => `Ainda não se sabe quem é "${name}" no grupo da PrimeFlow. O Emanuel escolhe a pessoa em Operação > WhatsApp > «Mensagens para a PrimeFlow» > «Quem se identifica».`);
}
