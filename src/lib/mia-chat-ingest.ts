import "server-only";
import mongoose from "mongoose";
import { linkMiaReplies, parseMiaInvoiceNotes, type WhatsAppMessage as ChatMessage } from "@/lib/cs-whatsapp";
import { isInvoiceInScope } from "@/lib/cs-invoices";
import { BRIDGE_MIA_SENDER, miaChatFromBridge, miaChatKey, repeatedMessages, type BridgeChatRow } from "@/lib/mia-chat-bridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { CsCase } from "@/models/CsCase";
import { CsInvoice } from "@/models/CsInvoice";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { CsMiaInvoiceNote } from "@/models/CsMiaInvoiceNote";
import { CsMiaMessage } from "@/models/CsMiaMessage";

export type MiaIngestResult = { imported: number; saved: number; linked: number; markedSent: number; until: string; missingInvoices: string[] };

/**
 * Grava mensagens da conversa com a Mia, venham da exportação (.txt) ou da ponte WhatsApp:
 * conversa em cs_mia_chat (sem duplicar), respostas novas da Mia, rascunhos que já foram enviados,
 * respostas ligadas aos pedidos, até onde a conversa está lida e as faturas anunciadas.
 * `miaName` é o remetente que conta como Mia (comparado sem maiúsculas).
 */
export async function ingestMiaChat(
  wid: mongoose.Types.ObjectId,
  messages: ChatMessage[],
  miaName: string,
  opts: { source: "importacao" | "ponte" } = { source: "importacao" },
): Promise<MiaIngestResult | null> {
  if (messages.length === 0) return null;
  const name = miaName.trim().toLowerCase();
  const isMia = (m: ChatMessage) => m.sender.toLowerCase() === name;
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).lean<{ coveredUntil: Date | null } | null>();
  const since = cov?.coveredUntil ? cov.coveredUntil.getTime() : 0;
  // A mesma mensagem pode chegar pela ponte e por um ficheiro exportado, com horas e nomes um pouco diferentes: não se repete.
  const times = messages.map((m) => m.at.getTime());
  const near = await CsMiaChat.find({
    workspaceId: wid,
    at: { $gte: new Date(times.reduce((a, t) => Math.min(a, t)) - 5 * 60_000), $lte: new Date(times.reduce((a, t) => Math.max(a, t)) + 5 * 60_000) },
  })
    .select("at from text")
    .lean<{ at: Date; from: string; text: string }[]>();
  const repeated = repeatedMessages(
    messages.map((m) => ({ at: m.at, from: isMia(m) ? "mia" : "emanuel", text: m.text.trim().slice(0, 4000) })),
    near,
  );
  const unseen = messages.filter((_, i) => !repeated.has(i));
  const fresh = unseen.filter((m) => m.at.getTime() > since);
  const fromMia = fresh.filter(isMia);
  // Guarda a conversa toda, as mensagens da Mia e as nossas, para dar contexto à rotina (sem duplicar se chegar outra vez).
  const chatOps = unseen.map((m) => {
    const from: "mia" | "emanuel" = isMia(m) ? "mia" : "emanuel";
    const text = m.text.trim().slice(0, 4000);
    const key = miaChatKey(m.at, from, m.text);
    return { updateOne: { filter: { workspaceId: wid, key }, update: { $setOnInsert: { workspaceId: wid, at: m.at, from, text, key } }, upsert: true } };
  });
  let saved = 0;
  for (let i = 0; i < chatOps.length; i += 500) {
    const r = await CsMiaChat.bulkWrite(chatOps.slice(i, i + 500), { ordered: false });
    saved += r.upsertedCount;
  }
  if (fromMia.length) {
    await CsMiaMessage.insertMany(
      fromMia.map((m) => ({ workspaceId: wid, direction: "pedido", status: "respondida", reply: m.text, reviewed: false, createdAt: m.at })),
    );
  }
  // As nossas mensagens na conversa: um rascunho cuja encomenda já foi citada depois de o criar passa a enviado.
  const fromMe = messages.filter((m) => !isMia(m));
  const via = opts.source === "ponte" ? "lida pela ponte WhatsApp" : "importada";
  let markedSent = 0;
  if (fromMe.length) {
    const drafts = await CsMiaMessage.find({ workspaceId: wid, status: "rascunho", deletedAt: null })
      .select("textEn textPt createdAt caseId")
      .lean();
    const sent = linkMiaReplies(
      fromMe.map((m) => ({ text: m.text, at: m.at })),
      drafts.map((d) => ({ id: String(d._id), text: `${d.textEn ?? ""} ${d.textPt ?? ""}`, sentAt: d.createdAt as Date })),
    );
    for (const l of sent) {
      await CsMiaMessage.updateOne(
        { _id: l.questionId, workspaceId: wid },
        { $set: { status: "enviada", updatedAt: l.at }, $inc: { sentCount: 1 } },
        { timestamps: false },
      );
      const d = drafts.find((x) => String(x._id) === l.questionId);
      if (d?.caseId) {
        const c = await CsCase.findOne({ _id: d.caseId, workspaceId: wid }).select("timeline").lean();
        if (c) {
          await CsCase.updateOne(
            { _id: d.caseId },
            { $set: { status: "a_aguardar_fornecedor" }, $push: { timeline: { at: l.at, n: ((c.timeline ?? []).length as number) + 1, summary: `Pedido enviado à Mia (detetado na conversa ${via}). A aguardar resposta.` } } },
          );
        }
      }
    }
    markedSent = sent.length;
  }
  // Liga as respostas que citam o número da encomenda aos pedidos já enviados e sem resposta.
  // Sem ler o conteúdo: fica replyReviewed false e a rotina decide se responde mesmo ou se é só "vamos verificar".
  let linked = 0;
  if (fromMia.length) {
    // Inclui os rascunhos ainda não enviados: se a Mia já respondeu sobre a encomenda depois de o rascunho ser criado, o pedido fica respondido e sai da mensagem junta.
    const open = await CsMiaMessage.find({ workspaceId: wid, status: { $in: ["enviada", "rascunho"] }, deletedAt: null })
      .select("textEn textPt updatedAt createdAt status")
      .lean();
    const links = linkMiaReplies(
      fromMia.map((m) => ({ text: m.text, at: m.at })),
      open.map((o) => ({ id: String(o._id), text: `${o.textEn ?? ""} ${o.textPt ?? ""}`, sentAt: (o.status === "rascunho" ? o.createdAt : o.updatedAt) as Date })),
    );
    for (const l of links) {
      await CsMiaMessage.updateOne(
        { _id: l.questionId, workspaceId: wid },
        { $set: { status: "respondida", replyReviewed: false, reply: `${l.at.toISOString().slice(0, 16).replace("T", " ")}: ${l.reply}`.slice(0, 2000) } },
      );
    }
    linked = links.length;
  }
  const first = messages.reduce((a, m) => (m.at < a ? m.at : a), messages[0].at);
  const last = messages.reduce((a, m) => (m.at > a ? m.at : a), messages[0].at);
  // $max: uma importação de uma exportação antiga nunca faz recuar o que a ponte já leu.
  await CsMiaCoverage.updateOne(
    { workspaceId: wid },
    { $max: { coveredUntil: last }, $setOnInsert: { coveredFrom: first } },
    { upsert: true },
  );
  // Faturas anunciadas pela Mia na conversa: atualiza o saldo das já registadas e lista as que faltam importar.
  const notes = parseMiaInvoiceNotes(messages, miaName);
  const missing: string[] = [];
  for (const n of notes) {
    if (!isInvoiceInScope(n.number)) continue;
    await CsMiaInvoiceNote.updateOne(
      { workspaceId: wid, number: n.number },
      { $set: { amount: n.amount, balance: n.balance, announcedAt: n.at } },
      { upsert: true },
    );
    const found = await CsInvoice.findOne({ workspaceId: wid, kind: "mia_imposto", number: new RegExp(`^${n.number}`, "i"), deletedAt: null }).select("_id").lean();
    if (!found) {
      missing.push(n.number);
      continue;
    }
    if (n.balance != null) await CsInvoice.updateOne({ _id: found._id }, { $set: { miaBalance: n.balance } });
  }
  return { imported: fromMia.length, saved, linked, markedSent, until: last.toISOString(), missingInvoices: [...new Set(missing)] };
}

/**
 * Passa para a conversa da app as mensagens lidas pela ponte no grupo do agente (o grupo inteiro).
 * O nosso lado são o número da JEL e quem escreve no grupo interno da equipa; todos os outros são o fornecedor.
 * Sem os dois grupos configurados não faz nada. Se `rows` vier vazio, usa as mensagens já guardadas do grupo do agente.
 */
export async function ingestMiaBridge(
  wid: mongoose.Types.ObjectId,
  cfg: { miaChatJid?: string | null; teamChatJid?: string | null },
  rows?: BridgeChatRow[],
): Promise<MiaIngestResult | null> {
  if (!cfg.miaChatJid || !cfg.teamChatJid) return null;
  const teamJids = (await WhatsAppMessage.distinct("senderJid", { workspaceId: wid, chatJid: cfg.teamChatJid, fromMe: false })) as string[];
  const source =
    rows ??
    (
      await WhatsAppMessage.find({ workspaceId: wid, chatJid: cfg.miaChatJid, kind: "texto" })
        .select("chatJid at text fromMe senderJid senderName")
        .sort({ at: 1 })
        .limit(5000)
        .lean()
    ).map((m) => ({ chatJid: m.chatJid, at: m.at, text: m.text ?? "", fromMe: Boolean(m.fromMe), senderJid: m.senderJid ?? "", senderName: m.senderName ?? "" }));
  // Quem escreve no grupo interno nesta mesma leitura também é da equipa.
  for (const r of rows ?? []) if (r.chatJid === cfg.teamChatJid && !r.fromMe && r.senderJid) teamJids.push(r.senderJid);
  const msgs = miaChatFromBridge(source, { chatJid: cfg.miaChatJid, teamJids });
  return msgs.length ? ingestMiaChat(wid, msgs, BRIDGE_MIA_SENDER, { source: "ponte" }) : null;
}
