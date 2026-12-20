"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { normalizePhone } from "@/lib/whatsapp-bridge-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { SEND_POLICIES, type SendPolicy } from "@/lib/whatsapp-outbox-core";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { BRIDGE_MIA_SENDER, miaChatFromBridge } from "@/lib/mia-chat-bridge";
import { ingestMiaChat } from "@/lib/mia-chat-ingest";

type Result = { ok?: boolean; error?: string };

async function admin() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (roleRank(user.role) < roleRank("admin")) return { user: null as never, error: "Só o proprietário ou um administrador pode ligar o WhatsApp." };
  return { user, error: null };
}

/** Pede à ponte um código de ligação para o número indicado (vale 2 horas). */
export async function requestWhatsAppPairingAction(phoneRaw: string): Promise<Result> {
  const { user, error } = await admin();
  if (error) return { error };
  const phone = normalizePhone(String(phoneRaw ?? ""));
  if (!phone) return { error: "Número inválido: escreva o número português (9 algarismos) ou o indicativo e o número, por exemplo 351912345678." };
  await connectToDatabase();
  const existing = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (existing && String(existing.workspaceId) !== String(user.workspaceId)) {
    return { error: "O WhatsApp já está ligado a outro espaço de trabalho." };
  }
  await WhatsAppBridge.updateOne(
    { key: "default" },
    {
      $set: {
        workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
        mode: "ligar",
        phone,
        pairingRequestedAt: new Date(),
        pairingCode: "",
        pairingCodeAt: null,
        lastError: "",
        updatedBy: new mongoose.Types.ObjectId(user.id),
      },
    },
    { upsert: true },
  );
  revalidatePath("/operacao/whatsapp");
  return { ok: true };
}

/** Para a ponte e apaga a sessão guardada. No telemóvel, o dispositivo deve ser removido também. */
export async function stopWhatsAppBridgeAction(): Promise<Result> {
  const { user, error } = await admin();
  if (error) return { error };
  await connectToDatabase();
  await WhatsAppBridge.updateOne(
    { key: "default", workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    {
      $set: {
        mode: "parado",
        authState: "",
        pairingCode: "",
        pairingCodeAt: null,
        updatedBy: new mongoose.Types.ObjectId(user.id),
      },
    },
  );
  revalidatePath("/operacao/whatsapp");
  return { ok: true };
}

/**
 * Escolhe o grupo da conversa com a Mia e qual dos participantes é a Mia. A partir daí as mensagens
 * desse grupo entram sozinhas na conversa da app (Atendimento), sem exportar à mão. As já lidas pela ponte entram logo.
 * Sem grupo (chatJid vazio) volta à importação manual.
 */
export async function setMiaChatAction(input: { chatJid: string; senderJid: string }): Promise<Result & { added?: number }> {
  const { user, error } = await admin();
  if (error) return { error };
  const chatJid = String(input.chatJid ?? "").trim().slice(0, 200);
  const senderJid = String(input.senderJid ?? "").trim().slice(0, 200);
  if (chatJid && !senderJid) return { error: "Escolha quem é a Mia nesse grupo." };
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const r = await WhatsAppBridge.updateOne(
    { key: "default", workspaceId: wid },
    { $set: { miaChatJid: chatJid, miaSenderJid: chatJid ? senderJid : "", updatedBy: new mongoose.Types.ObjectId(user.id) } },
  );
  if (r.matchedCount === 0) return { error: "Ligue primeiro o número do WhatsApp." };
  let added = 0;
  if (chatJid) {
    const rows = await WhatsAppMessage.find({ workspaceId: wid, chatJid, kind: "texto" })
      .select("chatJid at text fromMe senderJid senderName")
      .sort({ at: 1 })
      .limit(5000)
      .lean();
    const msgs = miaChatFromBridge(
      rows.map((m) => ({ chatJid: m.chatJid, at: m.at, text: m.text ?? "", fromMe: Boolean(m.fromMe), senderJid: m.senderJid ?? "", senderName: m.senderName ?? "" })),
      { chatJid, senderJid },
    );
    const res = await ingestMiaChat(wid, msgs, BRIDGE_MIA_SENDER, { source: "ponte" });
    added = res?.saved ?? 0;
  }
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return { ok: true, added };
}

/**
 * Regra de envio pelo WhatsApp (só o proprietário): tudo_com_sim = cada mensagem precisa do sim;
 * sensiveis_com_sim = só dinheiro, reembolsos, reclamações e a 1.ª mensagem num grupo.
 */
export async function setSendPolicyAction(policy: string): Promise<Result> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner") return { error: "Só o proprietário muda a regra de envio." };
  if (!SEND_POLICIES.includes(policy as SendPolicy)) return { error: "Regra inválida." };
  await connectToDatabase();
  const r = await WhatsAppBridge.updateOne(
    { key: "default", workspaceId: new mongoose.Types.ObjectId(user.workspaceId) },
    { $set: { sendPolicy: policy, updatedBy: new mongoose.Types.ObjectId(user.id) } },
  );
  if (r.matchedCount === 0) return { error: "Ligue primeiro o número do WhatsApp." };
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return { ok: true };
}
