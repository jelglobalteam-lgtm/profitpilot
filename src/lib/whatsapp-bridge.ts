import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { createHash } from "node:crypto";
import { DOC_MAX_BYTES, modeAfterRun, startMode, type BridgeMessageInput, type BridgeRequest } from "@/lib/whatsapp-bridge-core";
import { extractDocText } from "@/lib/whatsapp-docs";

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
    return { modo: "ler", estado: decrypt(b.authState), recuperar: await documentsToRecover(b.workspaceId, now) };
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
            update: { $set: messageFields(m), $setOnInsert: { receivedAt: now } },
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

  if (req.acao === "documento") {
    const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
    const bytes = new Uint8Array(Buffer.from(req.base64, "base64"));
    if (!bytes.length || bytes.length > DOC_MAX_BYTES) return { ok: true, ignorado: true };
    const sha = createHash("sha256").update(bytes).digest("hex");
    const m = req.mensagem;
    const filter = { workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId };
    const existing = await WhatsAppMessage.findOne(filter).select("docSha256").lean();
    if (existing?.docSha256 === sha) return { ok: true, repetido: true };
    let text = "";
    let status: "lido" | "sem_texto" | "erro" = "lido";
    try {
      text = await extractDocText(bytes, m.fileName, m.mimetype);
      if (!text.trim()) status = "sem_texto";
    } catch {
      status = "erro";
    }
    await WhatsAppMessage.updateOne(
      filter,
      {
        $set: { ...messageFields(m), docStatus: status, docText: text.trim() ? encrypt(text) : "", docSha256: sha, docSize: bytes.length },
        $setOnInsert: { receivedAt: now },
      },
      { upsert: true },
    );
    await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { lastRunAt: now } });
    return { ok: true, estado: status };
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

function messageFields(m: BridgeMessageInput) {
  return {
    isGroup: m.isGroup,
    fromMe: m.fromMe,
    senderJid: m.senderJid,
    senderName: m.senderName,
    at: new Date(m.at),
    kind: m.kind,
    text: m.text,
    fileName: m.fileName,
    mimetype: m.mimetype,
  };
}

/** Texto de um documento guardado (decifrado). */
export function docTextOf(row: { docText?: string | null }): string {
  if (!row.docText) return "";
  try {
    return decrypt(row.docText);
  } catch {
    return "";
  }
}

/**
 * Documentos guardados sem texto (por exemplo, recebidos antes de a ponte os descarregar).
 * A ponte pede ao telemóvel que os reenvie; no máximo 3 tentativas e só dos últimos 14 dias.
 */
async function documentsToRecover(workspaceId: unknown, now: Date) {
  const wid = new mongoose.Types.ObjectId(String(workspaceId));
  const rows = await WhatsAppMessage.find({
    workspaceId: wid,
    kind: "documento",
    docStatus: "",
    docTries: { $lt: 3 },
    at: { $gte: new Date(now.getTime() - 14 * 86_400_000) },
    fileName: { $regex: /\.(pdf|zip|txt|csv|xlsx|xls)$/i },
  })
    .sort({ at: -1 })
    .limit(10)
    .select("chatJid msgId fromMe senderJid")
    .lean();
  if (!rows.length) return [];
  await WhatsAppMessage.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $inc: { docTries: 1 } });
  return rows.map((r) => ({
    remoteJid: r.chatJid,
    id: r.msgId,
    fromMe: Boolean(r.fromMe),
    ...(r.chatJid.endsWith("@g.us") && !r.fromMe && r.senderJid ? { participant: r.senderJid } : {}),
  }));
}
