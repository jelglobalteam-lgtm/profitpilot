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
import { groupSenders } from "@/lib/mia-chat-bridge";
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

  const chats: WaChatView[] = chatsRaw.map((c) => ({ jid: c.jid, name: c.name || "(sem nome)", isGroup: Boolean(c.isGroup) }));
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
  // Participantes de cada grupo (sem o nosso número), para escolher quem é a Mia.
  const senderRows = bridge
    ? await WhatsAppMessage.aggregate<{ _id: { chatJid: string; senderJid: string }; senderName: string }>([
        { $match: { workspaceId: wid, isGroup: true, fromMe: false, senderJid: { $ne: "" } } },
        { $group: { _id: { chatJid: "$chatJid", senderJid: "$senderJid" }, senderName: { $last: "$senderName" } } },
      ])
    : [];
  const sendersByChat: Record<string, { jid: string; name: string }[]> = {};
  for (const c of chatsRaw.filter((x) => x.isGroup)) {
    sendersByChat[c.jid] = groupSenders(
      senderRows.filter((r) => r._id.chatJid === c.jid).map((r) => ({ senderJid: r._id.senderJid, senderName: r.senderName ?? "", fromMe: false })),
    );
  }
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).select("coveredUntil bridgeReadAt").lean();

  return (
    <WhatsAppClient
      canEdit={roleRank(user.role) >= roleRank("admin")}
      status={bridgeStatus(bridge, now)}
      phone={bridge?.phone ?? ""}
      pairingCode={code ? formatPairingCode(code) : null}
      lastRunAt={bridge?.lastRunAt ? bridge.lastRunAt.toISOString() : null}
      lastError={bridge?.lastError ?? ""}
      chats={chats}
      selectedChat={chat}
      messages={messages}
      mia={{
        chatJid: bridge?.miaChatJid ?? "",
        senderJid: bridge?.miaSenderJid ?? "",
        sendersByChat,
        coveredUntil: cov?.coveredUntil ? cov.coveredUntil.toISOString() : null,
        bridgeReadAt: cov?.bridgeReadAt ? cov.bridgeReadAt.toISOString() : null,
      }}
      send={{ policy: bridge?.sendPolicy ?? "tudo_com_sim", isOwner: user.role === "owner" }}
    />
  );
}
