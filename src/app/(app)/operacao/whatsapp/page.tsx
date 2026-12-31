import type { Metadata } from "next";
import { redirect } from "next/navigation";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { bridgeStatus, formatPairingCode, pairingCodeVisible, readingStopped } from "@/lib/whatsapp-bridge-core";
import { bridgeWithoutSession } from "@/lib/whatsapp-bridge-read";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { openAsks, repliesEnabled } from "@/lib/team-asks";
import { teamSenders } from "@/lib/team-reminders";
import { loadMiaPanel } from "@/lib/mia-panel-data";
import { WhatsAppClient, type WaAskView, type WaChatView, type WaPersonView, type WaSentView } from "./whatsapp-client";
import { loadPrimeflowPanel } from "@/lib/primeflow-panel-data";
import { MiaPanel } from "./mia-panel";
import { PendingSignal } from "@/components/pending-signal";
import { PrimeflowPanel } from "./primeflow-panel";

export const metadata: Metadata = { title: "WhatsApp · Operação" };
export const dynamic = "force-dynamic";

/**
 * No topo, as mensagens para a Mia por aprovar (único sítio de aprovação, 21/12/2026). Por baixo, só o estado: ligação, última leitura, grupos lidos (com o número de mensagens) e as últimas 5 mensagens
 * que saíram para o grupo da equipa. As mensagens lidas e os documentos ficam na base, para as rotinas (Chefe, 21/12/2026).
 */
export default async function WhatsAppPage() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const now = new Date();

  const bridge = await bridgeWithoutSession({ key: "default", workspaceId: wid });
  // Tudo ao mesmo tempo: umas leituras atrás das outras somavam segundos.
  const panels = Promise.all([loadMiaPanel({ workspaceId: user.workspaceId, role: user.role }), loadPrimeflowPanel(wid, user.role)]);
  // Só se espera por eles mais abaixo: uma falha antes disso não pode ficar sem dono.
  panels.catch(() => {});
  const [chatsRaw, counts, sentRaw, asksRaw, senders, repliesOn] = bridge
    ? await Promise.all([
        WhatsAppChat.find({ workspaceId: wid, isGroup: true }).select("jid name").limit(300).lean(),
        WhatsAppMessage.aggregate<{ _id: string; n: number }>([
          { $match: { workspaceId: wid } },
          { $group: { _id: "$chatJid", n: { $sum: 1 } } },
        ]),
        bridge.teamChatJid
          ? WhatsAppOutbox.find({ workspaceId: wid, chatJid: bridge.teamChatJid, status: "enviada" })
              .sort({ sentAt: -1 })
              .limit(5)
              .select("text sentAt kind")
              .lean()
          : Promise.resolve([]),
        openAsks(wid, now),
        bridge.teamChatJid ? teamSenders(wid, bridge.teamChatJid) : Promise.resolve([]),
        repliesEnabled(bridge),
      ])
    : [[], [], [], [], [], false];

  // Um grupo por nome (o WhatsApp pode ter dois com o mesmo nome) e só os que já têm mensagens.
  const countBy = new Map(counts.map((c) => [c._id, c.n]));
  const byName = new Map<string, WaChatView>();
  for (const c of chatsRaw) {
    const name = c.name || "(sem nome)";
    const n = countBy.get(c.jid) ?? 0;
    if (n === 0) continue;
    const role = c.jid === bridge?.miaChatJid ? "mia" : c.jid === bridge?.teamChatJid ? "equipa" : bridge?.primeflowChatJid && c.jid === bridge.primeflowChatJid ? "primeflow" : bridge?.agencyChatJid && c.jid === bridge.agencyChatJid ? "agencia" : "";
    const prev = byName.get(name.toLowerCase());
    if (!prev || role || n > prev.messages) byName.set(name.toLowerCase(), { jid: c.jid, name, messages: (prev?.messages ?? 0) + n, role });
  }
  const groups = [...byName.values()].sort((a, b) => b.messages - a.messages);
  const sent: WaSentView[] = sentRaw.map((m) => ({
    id: String(m._id),
    text: m.text,
    at: m.sentAt ? m.sentAt.toISOString() : null,
  }));
  const code = pairingCodeVisible(bridge, now);
  // Pedidos da equipa ao Chefe, no grupo, ainda sem fim.
  const asks: WaAskView[] = asksRaw.map((a) => ({ id: a.id, who: a.quem, status: a.estado, since: a.neste_estado_desde, late: a.atrasado, note: a.nota, text: a.mensagens.join("\n") }));
  // Quem já escreveu no grupo da equipa, para escolher a quem o Chefe está sempre atento.
  const heard = new Set(bridge?.teamHeardJids ?? []);
  const people: WaPersonView[] = senders
    .filter((s) => s.name)
    .map((s) => ({ jid: s.jid, name: s.name, heard: heard.has(s.jid) }))
    .sort((a, b) => a.name.localeCompare(b.name, "pt"));
  const [mia, primeflow] = await panels;

  return (
    <WhatsAppClient
      canEdit={roleRank(user.role) >= roleRank("admin")}
      status={bridgeStatus(bridge, now)}
      phone={bridge?.phone ?? ""}
      pairingCode={code ? formatPairingCode(code) : null}
      lastRunAt={bridge?.lastRunAt ? bridge.lastRunAt.toISOString() : null}
      now={now.toISOString()}
      lastError={bridge?.lastError ?? ""}
      readingStopped={readingStopped(bridge, now)}
      groups={groups}
      sent={sent}
      asks={asks}
      people={people}
      replies={bridge && repliesOn ? { on: true, error: bridge.teamWakeError ?? "" } : { on: false, error: "" }}
      mia={
        <>
          <PendingSignal of={mia.whatsapp.outbox.filter((o) => o.status === "por_aprovar").map((o) => o.id).concat(mia.messages.map((m) => `${m.id}:${m.status}`), (primeflow?.open ?? []).map((o) => `${o.id}:${o.status}`)).join()} />
          <MiaPanel messages={mia.messages} whatsapp={mia.whatsapp} coverage={mia.coverage} unanswered={mia.unanswered} asked={mia.asked} now={now.toISOString()} />
          {primeflow && <PrimeflowPanel {...primeflow} canApprove={user.role === "owner"} />}
        </>
      }
    />
  );
}
