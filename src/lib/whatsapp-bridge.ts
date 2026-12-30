import "server-only";
import mongoose from "mongoose";
import { queueApprovalNotice } from "@/lib/mia-approval-notice";
import { connectToDatabase } from "@/lib/db";
import { decrypt, encrypt } from "@/lib/crypto";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat, type WhatsAppChatDoc } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppDocument } from "@/models/WhatsAppDocument";
import { createHash } from "node:crypto";
import { DOC_MAX_BYTES, modeAfterRun, startMode, type BridgeMessageInput, type BridgeRequest } from "@/lib/whatsapp-bridge-core";
import { extractDocText } from "@/lib/whatsapp-docs";
import { noteQuestions, refreshAsksTracking } from "@/lib/mia-review";
import { catchUpMiaFromWhatsApp, importMiaDocumentText, importMiaMessageText, MIA_LEDGER_KINDS, refreshDisputes, refreshParcels, refreshReships } from "@/lib/mia-whatsapp-sync";
import { after } from "next/server";
import { ingestMiaBridge } from "@/lib/mia-chat-ingest";
import { DEFAULT_MIA_GROUP_NAME, DEFAULT_TEAM_GROUP_NAME, groupByName } from "@/lib/mia-chat-bridge";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { loadPauses } from "@/lib/automation-pause";
import { recordRun, snapshotClaudeRuns } from "@/lib/automation-log";
import { SENDS_PER_RUN } from "@/lib/whatsapp-outbox-core";
import { configurePrimeflowGroup } from "@/lib/primeflow-group";
import { warnUnreceived } from "@/lib/collection-flow/agency";
import { claimForRun, reconcileEchoes, reportSend } from "@/lib/whatsapp-outbox";
import { queueTeamReminders } from "@/lib/team-reminders";
import { noteAsks, repliesEnabled, teamConversation } from "@/lib/team-asks";
import { clearMediaRefs } from "@/lib/whatsapp-image";

/** Lógica de servidor da ponte WhatsApp: o que a execução no GitHub pede e entrega. */

export async function handleBridgeRequest(req: BridgeRequest, runId: string): Promise<Record<string, unknown>> {
  await connectToDatabase();
  const now = new Date();
  const b = await WhatsAppBridge.findOne({ key: "default" });
  if (!b) return req.acao === "inicio" ? { modo: "parado" } : { ok: true };
  const mode = startMode(b, now);

  if (req.acao === "inicio") {
    const pauses = await loadPauses();
    // Leitura do WhatsApp parada na página Automações. Uma ligação nova pelo telemóvel nunca se trava.
    if (mode === "ler" && pauses.of("ponte").paused) return { modo: "parado" };
    await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { lastRunAt: now } });
    if (mode === "parado") return { modo: "parado" };
    if (mode === "ligar") return { modo: "ligar", telefone: b.phone };
    // Com «Parar tudo», a ponte só lê: não cria lembretes, não envia e não responde no grupo.
    if (pauses.all.paused) {
      return { modo: "ler", estado: decrypt(b.authState), recuperar: await documentsToRecover(b.workspaceId, now), respostas: false, membrosDe: b.primeflowChatJid };
    }
    // Nada sai ao ligar: as aprovadas pedem-se depois de os grupos serem lidos ("enviar_lidas"). Uma falha aqui não trava a leitura.
    // Lembretes da equipa de hoje (tarefas e coleções), uma vez por dia a partir das 09:00 de Lisboa.
    if (!pauses.of("equipa_lembretes").paused) await queueTeamReminders(b, now).catch(() => null);
    return { modo: "ler", estado: decrypt(b.authState), recuperar: await documentsToRecover(b.workspaceId, now), respostas: !pauses.of("equipa_respostas").paused && (await repliesEnabled(b).catch(() => false)), membrosDe: b.primeflowChatJid };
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
              $set: { ...messageFields(m), ...(m.media ? { mediaRef: encrypt(m.media) } : {}) },
              $setOnInsert: { receivedAt: now },
            },
            upsert: true,
          },
        })),
        { ordered: false },
      );
      // Saldos e recargas da Mia: guardados à parte para a conferência de faturas. Uma falha aqui não trava a ponte.
      for (const m of req.mensagens) {
        if (!MIA_LEDGER_KINDS.includes(m.kind) || !m.text) continue;
        await importMiaMessageText(wid, m.text, new Date(m.at)).catch(() => null);
      }
      // Conversa com a Mia: entra sozinha em cs_mia_chat, como a importação manual. Uma falha aqui não trava a ponte.
      await ingestMiaFromBridge(wid, b, req.mensagens).catch(() => null);
      // Mensagens nossas no grupo confirmam envios de que a app não teve notícia.
      await reconcileEchoes(b, req.mensagens.map((m) => ({ ...m, text: m.text ?? "" })), now).catch(() => null);
    }
    // Pedidos ao Chefe no grupo da equipa. Uma falha aqui não trava a ponte.
    await noteAsks(b, req.mensagens, req.apagadas, now).catch((e) => console.error("[whatsapp-ponte] pedidos do grupo:", e?.message ?? e));
    await clearMediaRefs(wid, req.apagadas, now).catch((e) => console.error("[whatsapp-ponte] referências antigas:", e?.message ?? e));
    if (req.grupos.length) {
      await WhatsAppChat.bulkWrite(
        req.grupos.map((g) => ({
          updateOne: {
            filter: { workspaceId: wid, jid: g.jid },
            update: { $set: { name: g.nome, isGroup: g.jid.endsWith("@g.us"), ...(g.membros ? { members: g.membros.map((m) => ({ jid: m.jid, phone: m.telefone })) as unknown as WhatsAppChatDoc["members"] } : {}), updatedAt: now } },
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
    const key = { workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId, part: req.parte };
    const existing = await WhatsAppDocument.findOne(key).select("sha256").lean();
    if (existing?.sha256 === sha) return { ok: true, repetido: true };
    let text = "";
    let status: "lido" | "sem_texto" | "erro" = "lido";
    try {
      text = await extractDocText(bytes, req.parte || m.fileName, req.parte ? "" : m.mimetype);
      if (!text.trim()) status = "sem_texto";
    } catch {
      status = "erro";
    }
    await WhatsAppDocument.updateOne(
      key,
      {
        $set: {
          fileName: m.fileName,
          status,
          text: text.trim() ? encrypt(text) : "",
          textLength: text.length,
          sha256: sha,
          size: bytes.length,
          at: new Date(m.at),
        },
        $setOnInsert: { receivedAt: now },
      },
      { upsert: true },
    );
    // Faturas e saldos da Mia: passam sozinhos para a conferência de faturas. Uma falha aqui não trava a ponte.
    if (status === "lido") await importMiaDocumentText(wid, req.parte || m.fileName, text).catch(() => null);
    const parts = await WhatsAppDocument.find({ workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId }).select("status").lean();
    const summary = parts.some((p) => p.status === "lido") ? "lido" : parts.some((p) => p.status === "erro") ? "erro" : "sem_texto";
    await WhatsAppMessage.updateOne(
      { workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId },
      {
        $set: { ...messageFields(m), docStatus: summary, docParts: parts.length, docTotal: req.total },
        $setOnInsert: { receivedAt: now },
      },
      { upsert: true },
    );
    await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { lastRunAt: now } });
    return { ok: true, estado: status };
  }

  if (req.acao === "total") {
    const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
    const m = req.mensagem;
    const parts = await WhatsAppDocument.countDocuments({ workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId });
    await WhatsAppMessage.updateOne(
      { workspaceId: wid, chatJid: m.chatJid, msgId: m.msgId },
      { $set: { docParts: parts, docTotal: req.total } },
    );
    return { ok: true };
  }

  // Os grupos estão lidos e entregues: só agora se sabe se alguém lá escreveu entretanto. Uma falha num grupo não trava os outros.
  if (req.acao === "enviar_lidas") {
    if (mode !== "ler") return { enviar: [] };
    const pauses = await loadPauses();
    if (pauses.all.paused || pauses.of("ponte").paused) return { enviar: [] };
    if (!pauses.of("equipa_avisos").paused) await queueApprovalNotice(b, now).catch((e) => console.error("[whatsapp-ponte] aviso por aprovar:", e?.message ?? e));
    const team = await claimForRun(b, runId, now, "equipa").catch(() => []);
    const mia = await claimForRun(b, runId, now, "mia").catch(() => []);
    // Para fora da equipa seguem no máximo SENDS_PER_RUN no total: o que não couber fica para a leitura seguinte.
    const primeflow = await claimForRun(b, runId, now, "primeflow", SENDS_PER_RUN - mia.length).catch(() => []);
    const agency = await claimForRun(b, runId, now, "agencia", Math.max(0, SENDS_PER_RUN - mia.length - primeflow.length)).catch(() => []);
    await warnUnreceived(new mongoose.Types.ObjectId(String(b.workspaceId)), now).catch((e) => console.error("[whatsapp-ponte] aviso da agência:", e?.message ?? e));
    return { enviar: [...team, ...mia, ...primeflow, ...agency] };
  }

  if (req.acao === "conversa") return teamConversation(b, runId, now);

  if (req.acao === "enviado") {
    await reportSend(b, req, now);
    return { ok: true };
  }

  // fim
  const next = modeAfterRun(mode, req.resultado);
  const set: Record<string, unknown> = {
    lastRunAt: now,
    lastResult: req.resultado,
    lastError: req.resultado === "erro" ? (req.erro ?? "").slice(0, 300) : "",
    mode: next,
  };
  if (req.resultado === "lido" || req.resultado === "ligado") set.lastReadAt = now;
  if (req.resultado === "ligado") {
    set.linkedAt = now;
    set.pairingCode = "";
    set.pairingCodeAt = null;
  }
  if (req.resultado === "desligado") set.authState = "";
  await WhatsAppBridge.updateOne({ _id: b._id }, { $set: set });
  const read = req.resultado === "lido" || req.resultado === "ligado";
  await recordRun("ponte", { runId: runId || now.toISOString(), at: now, ok: read ? 1 : 0, failed: read ? 0 : 1, error: read ? "" : req.erro || `Terminou como «${req.resultado}».` });
  // Faturas, saldos e extratos guardados que ainda não passaram para a conferência. Uma falha aqui não trava a ponte.
  if (req.resultado === "lido") await catchUpMiaFromWhatsApp(b._id, String(b.workspaceId)).catch(() => null);
  // Pacotes por encomenda na PrimeFlow (taxas a dobrar): depois da resposta, no máximo de 6 em 6 horas.
  if (req.resultado === "lido") {
    const wid = String(b.workspaceId);
    after(() => refreshPrimeflow(wid, now));
    after(() => snapshotClaudeRuns(wid));
  }
  // Grupos ainda por configurar: escolhidos pelo nome, gravados e com o que já foi lido passado logo para a app.
  if (req.resultado === "lido" && (!b.miaChatJid || !b.teamChatJid)) {
    const cfg = await autoConfigureMiaGroups(b).catch(() => null);
    if (cfg) {
      b.miaChatJid = cfg.miaChatJid;
      b.teamChatJid = cfg.teamChatJid;
    }
  }
  if (req.resultado === "lido" && !b.primeflowChatJid) await configurePrimeflowGroup(b).catch(() => null);
  // Leitura completa com o grupo da Mia escolhido: a conversa na app está em dia até agora (a rotina confere esta hora).
  if (req.resultado === "lido" && b.miaChatJid && b.teamChatJid) {
    await CsMiaCoverage.updateOne({ workspaceId: b.workspaceId }, { $set: { bridgeReadAt: now } }, { upsert: true }).catch(() => null);
    await noteQuestions(new mongoose.Types.ObjectId(String(b.workspaceId))).catch((e) => console.error("[whatsapp-ponte] perguntas dos casos por registar:", e));
  }
  console.info(`[whatsapp-ponte] execução ${runId}: ${req.resultado}`);
  return { ok: true, modo: next };
}

/** Consultas à PrimeFlow, uma a seguir à outra: leem as mesmas páginas. Uma falha não trava as seguintes e fica no registo. */
async function refreshPrimeflow(wid: string, now: Date): Promise<void> {
  if ((await loadPauses()).of("primeflow_leitura").paused) return;
  let ok = 0;
  const errors: string[] = [];
  for (const [what, refresh] of [["pacotes", refreshParcels], ["reenvios", refreshReships], ["disputas", refreshDisputes], ["mensagens à Mia", (id: string) => refreshAsksTracking(id, now)]] as const) {
    try {
      if (await refresh(wid)) ok++;
    } catch (e) {
      errors.push(`${what}: ${e instanceof Error ? e.message : "erro"}`);
    }
  }
  if (ok || errors.length) await recordRun("primeflow_leitura", { runId: now.toISOString(), at: now, ok, failed: errors.length, error: errors.join(" | ") });
}

/** Escolhe pelo nome o grupo do agente e o grupo interno da equipa que faltarem, grava-os e passa o que já foi lido. */
async function autoConfigureMiaGroups(b: { _id: mongoose.Types.ObjectId; workspaceId: unknown; miaChatJid?: string | null; teamChatJid?: string | null }) {
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const chats = (await WhatsAppChat.find({ workspaceId: wid, isGroup: true }).select("jid name").lean()).map((c) => ({
    jid: String(c.jid),
    name: String(c.name ?? ""),
  }));
  const miaChatJid = b.miaChatJid || groupByName(chats, DEFAULT_MIA_GROUP_NAME);
  const teamChatJid = b.teamChatJid || groupByName(chats, DEFAULT_TEAM_GROUP_NAME);
  if (!miaChatJid || !teamChatJid || miaChatJid === teamChatJid) return null;
  await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { miaChatJid, teamChatJid } });
  await ingestMiaBridge(wid, { miaChatJid, teamChatJid });
  return { miaChatJid, teamChatJid };
}

/** Passa as mensagens de texto do grupo do agente para a conversa da app (cs_mia_chat, respostas, rascunhos enviados). */
async function ingestMiaFromBridge(
  wid: mongoose.Types.ObjectId,
  b: { miaChatJid?: string | null; teamChatJid?: string | null },
  mensagens: BridgeMessageInput[],
) {
  const rows = mensagens
    .filter((m) => m.kind === "texto")
    .map((m) => ({ chatJid: m.chatJid, at: new Date(m.at), text: m.text ?? "", fromMe: m.fromMe, senderJid: m.senderJid ?? "", senderName: m.senderName ?? "" }));
  await ingestMiaBridge(wid, b, rows);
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

/** Texto de cada ficheiro de um documento (num zip, cada ficheiro útil), decifrado. */
export async function documentTexts(
  workspaceId: mongoose.Types.ObjectId,
  refs: { chatJid: string; msgId: string }[],
  maxChars: number,
): Promise<Map<string, { parte: string; estado: string; caracteres: number; texto: string }[]>> {
  const out = new Map<string, { parte: string; estado: string; caracteres: number; texto: string }[]>();
  if (!refs.length) return out;
  const rows = await WhatsAppDocument.find({ workspaceId, $or: refs.map((r) => ({ chatJid: r.chatJid, msgId: r.msgId })) })
    .sort({ part: 1 })
    .lean();
  for (const r of rows) {
    let texto = "";
    if (r.text && maxChars > 0) {
      try {
        texto = decrypt(r.text).slice(0, maxChars);
      } catch {
        texto = "";
      }
    }
    const k = `${r.chatJid}|${r.msgId}`;
    const list = out.get(k) ?? [];
    list.push({ parte: r.part || r.fileName, estado: r.status, caracteres: r.textLength ?? 0, texto });
    out.set(k, list);
  }
  return out;
}

/**
 * Documentos guardados sem texto (por exemplo, recebidos antes de a ponte os descarregar).
 * A ponte pede ao telemóvel que os reenvie; no máximo 3 tentativas e só dos últimos 14 dias.
 */
async function documentsToRecover(workspaceId: unknown, now: Date) {
  const wid = new mongoose.Types.ObjectId(String(workspaceId));
  const rows = await WhatsAppMessage.find({
    workspaceId: wid,
    docTries: { $not: { $gte: 3 } },
    at: { $gte: new Date(now.getTime() - 14 * 86_400_000) },
    $or: [
      // Com referência ao anexo, a ponte volta a descarregá-lo sozinha: por ler, incompleto
      // (ex.: imagens que ficaram por ler) ou lido antes de se saber o total de partes.
      {
        mediaRef: { $nin: ["", null] },
        $or: [
          { docStatus: { $in: ["", null] } },
          { $expr: { $lt: ["$docParts", "$docTotal"] } },
          { docTotal: { $exists: false } },
        ],
      },
      // Sem referência (mensagens antigas): só resta pedir ao telemóvel que o reenvie.
      // (Mensagens gravadas antes do PR 22 não têm docStatus.)
      { kind: "documento", docStatus: { $in: ["", null] }, fileName: { $regex: /\.(pdf|zip|txt|csv|xlsx|xls)$/i } },
    ],
  })
    .sort({ at: -1 })
    .limit(10)
    .select("chatJid msgId fromMe senderJid +mediaRef")
    .lean();
  if (!rows.length) return [];
  await WhatsAppMessage.updateMany({ _id: { $in: rows.map((r) => r._id) } }, { $inc: { docTries: 1 } });
  // Partes já guardadas, para a ponte não as voltar a ler.
  const done = await WhatsAppDocument.find({
    workspaceId: wid,
    $or: rows.map((r) => ({ chatJid: r.chatJid, msgId: r.msgId })),
    status: { $in: ["lido", "sem_texto"] },
  })
    .select("chatJid msgId part")
    .lean();
  const doneBy = new Map<string, string[]>();
  for (const d of done) {
    const k = `${d.chatJid}|${d.msgId}`;
    doneBy.set(k, [...(doneBy.get(k) ?? []), d.part ?? ""]);
  }
  return rows.map((r) => {
    let media: string | undefined;
    try {
      media = r.mediaRef ? decrypt(r.mediaRef) : undefined;
    } catch {
      media = undefined;
    }
    return {
      remoteJid: r.chatJid,
      id: r.msgId,
      fromMe: Boolean(r.fromMe),
      ...(r.chatJid.endsWith("@g.us") && !r.fromMe && r.senderJid ? { participant: r.senderJid } : {}),
      ...(media ? { media, feitas: (doneBy.get(`${r.chatJid}|${r.msgId}`) ?? []).slice(0, 2000) } : {}),
    };
  });
}
