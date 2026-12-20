import type { Metadata } from "next";
import { redirect } from "next/navigation";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { bridgeStatus, formatPairingCode, pairingCodeVisible } from "@/lib/whatsapp-bridge-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { documentTexts } from "@/lib/whatsapp-bridge";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { WhatsAppClient, type WaChatView, type WaMessageView } from "./whatsapp-client";

export const metadata: Metadata = { title: "WhatsApp · Operação" };
export const dynamic = "force-dynamic";

export default async function WhatsAppPage({ searchParams }: { searchParams: Promise<{ chat?: string }> }) {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  const params = await searchParams;
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const now = new Date();

  const bridge = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).lean();
  const chatsRaw = bridge ? await WhatsAppChat.find({ workspaceId: wid }).sort({ name: 1 }).limit(300).lean() : [];
  const chat = params.chat && chatsRaw.some((c) => c.jid === params.chat) ? params.chat : "";
  const msgsRaw = bridge
    ? await WhatsAppMessage.find({ workspaceId: wid, ...(chat ? { chatJid: chat } : {}) })
        .sort({ at: -1 })
        .limit(150)
        .lean()
    : [];
  const names = new Map(chatsRaw.map((c) => [c.jid, c.name]));
  const docs = await documentTexts(
    wid,
    msgsRaw.filter((m) => m.docStatus === "lido").map((m) => ({ chatJid: m.chatJid, msgId: m.msgId })),
    20_000,
  );

  // Só conversas com mensagens lidas, uma por nome (o WhatsApp pode ter dois grupos com o mesmo nome).
  const counts = bridge
    ? await WhatsAppMessage.aggregate<{ _id: string; n: number }>([
        { $match: { workspaceId: wid } },
        { $group: { _id: "$chatJid", n: { $sum: 1 } } },
      ])
    : [];
  const countBy = new Map(counts.map((c) => [c._id, c.n]));
  const seen = new Set<string>();
  const chats: WaChatView[] = [];
  for (const c of [...chatsRaw].sort((a, b) => (countBy.get(b.jid) ?? 0) - (countBy.get(a.jid) ?? 0))) {
    const name = c.name || "(sem nome)";
    const n = countBy.get(c.jid) ?? 0;
    if (n === 0 && c.jid !== chat) continue;
    if (seen.has(name.toLowerCase()) && c.jid !== chat) continue;
    seen.add(name.toLowerCase());
    chats.push({ jid: c.jid, name, isGroup: Boolean(c.isGroup), messages: n });
  }
  chats.sort((a, b) => a.name.localeCompare(b.name, "pt"));
  const messages: WaMessageView[] = msgsRaw.map((m) => ({
    id: String(m._id),
    chat: names.get(m.chatJid) || (m.isGroup ? "Grupo" : "Conversa"),
    sender: m.fromMe ? "JEL" : m.senderName || "Participante",
    at: m.at.toISOString(),
    kind: m.kind,
    text: m.text,
    fileName: m.fileName,
    docStatus: m.docStatus ?? "",
    docParts: (docs.get(`${m.chatJid}|${m.msgId}`) ?? []).filter((d) => d.texto).map((d) => ({ name: d.parte, text: d.texto })),
  }));
  const code = pairingCodeVisible(bridge, now);
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).select("bridgeReadAt").lean();

  return (
    <WhatsAppClient
      canEdit={roleRank(user.role) >= roleRank("admin")}
      status={bridgeStatus(bridge, now)}
      phone={bridge?.phone ?? ""}
      pairingCode={code ? formatPairingCode(code) : null}
      lastRunAt={bridge?.lastRunAt ? bridge.lastRunAt.toISOString() : null}
      now={now.toISOString()}
      lastError={bridge?.lastError ?? ""}
      chats={chats}
      selectedChat={chat}
      messages={messages}
      mia={{
        groupName: bridge?.miaChatJid ? names.get(bridge.miaChatJid) || "Grupo da Mia" : "",
        teamGroupName: bridge?.teamChatJid ? names.get(bridge.teamChatJid) || "Grupo da equipa" : "",
        bridgeReadAt: cov?.bridgeReadAt ? cov.bridgeReadAt.toISOString() : null,
      }}
      send={{
        policy: bridge?.sendPolicy ?? "tudo_com_sim",
        teamRemindersAuto: Boolean(bridge?.teamRemindersAuto),
        isOwner: user.role === "owner",
      }}
    />
  );
}
