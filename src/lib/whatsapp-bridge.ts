import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { modeAfterRun, startMode, type BridgeRequest } from "@/lib/whatsapp-bridge-core";

/** Lógica de servidor da ponte WhatsApp: o que a execução no GitHub pede e entrega. */

export async function handleBridgeRequest(req: BridgeRequest, runId: string): Promise<Record<string, unknown>> {
  await connectToDatabase();
  const now = new Date();
  const b = await WhatsAppBridge.findOne({ key: "default" });
  if (!b) return req.acao === "inicio" ? { modo: "parado" } : { ok: true };
  const mode = startMode(b, now);

  if (req.acao === "inicio") {
    await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { lastRunAt: now } });
    if (mode === "parado") return { modo: "parado" };
    if (mode === "ligar") return { modo: "ligar", telefone: b.phone };
    return { modo: "ler", estado: decrypt(b.authState) };
  }

  if (mode === "parado") return { ok: true, ignorado: true };

  if (req.acao === "codigo") {
    if (mode !== "ligar") return { ok: true, ignorado: true };
    await WhatsAppBridge.updateOne(
      { _id: b._id },
      { $set: { pairingCode: req.codigo.toUpperCase(), pairingCodeAt: now, lastRunAt: now } },
    );
    return { ok: true };
  }

  if (req.acao === "guardar") {
    const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
    if (req.mensagens.length) {
      await WhatsAppMessage.bulkWrite(
        req.mensagens.map((m) => ({
          updateOne: {
            filter: { workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId },
            update: {
              $set: {
                isGroup: m.isGroup,
                fromMe: m.fromMe,
                senderJid: m.senderJid,
                senderName: m.senderName,
                at: new Date(m.at),
                kind: m.kind,
                text: m.text,
                fileName: m.fileName,
                mimetype: m.mimetype,
              },
              $setOnInsert: { receivedAt: now },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }
    if (req.grupos.length) {
      await WhatsAppChat.bulkWrite(
        req.grupos.map((g) => ({
          updateOne: {
            filter: { workspaceId: wid, jid: g.jid },
            update: { $set: { name: g.nome, isGroup: g.jid.endsWith("@g.us"), updatedAt: now } },
            upsert: true,
          },
        })),
        { ordered: false },
      );
    }
    const set: Record<string, unknown> = { lastRunAt: now };
    if (req.estado) set.authState = encrypt(req.estado);
    if (req.mensagens.length) {
      set.lastMessageAt = new Date(Math.max(...req.mensagens.map((m) => Date.parse(m.at))));
    }
    await WhatsAppBridge.updateOne({ _id: b._id }, { $set: set });
    return { ok: true, guardadas: req.mensagens.length };
  }

  // fim
  const next = modeAfterRun(mode, req.resultado);
  const set: Record<string, unknown> = {
    lastRunAt: now,
    lastResult: req.resultado,
    lastError: req.resultado === "erro" ? (req.erro ?? "").slice(0, 300) : "",
    mode: next,
  };
  if (req.resultado === "ligado") {
    set.linkedAt = now;
    set.pairingCode = "";
    set.pairingCodeAt = null;
  }
  if (req.resultado === "desligado") set.authState = "";
  await WhatsAppBridge.updateOne({ _id: b._id }, { $set: set });
  console.info(`[whatsapp-ponte] execução ${runId}: ${req.resultado}`);
  return { ok: true, modo: next };
}
