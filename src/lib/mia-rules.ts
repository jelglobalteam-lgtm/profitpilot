import "server-only";
import mongoose from "mongoose";
import { plainText } from "@/lib/cs-case-search";
import { connectToDatabase } from "@/lib/db";
import { miaTeamJids } from "@/lib/mia-asked";
import { sameSubject, subjects } from "@/lib/mia-asked-core";
import { miaChatKey, repeatedMessages } from "@/lib/mia-chat-bridge";
import { answersAbout, checkVerdict, holdsSends, lateMessages, RULES_FROM, uncheckedMessages, type Answer, type MiaMessage, type RuleVerdict } from "@/lib/mia-rules-core";
import { CsMiaChat } from "@/models/CsMiaChat";
import { MiaRuleCheck } from "@/models/MiaRuleCheck";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Mensagens da Mia por comparar com as nossas regras, a gravação dessa comparação e a procura no que ela já respondeu. */

type Wid = mongoose.Types.ObjectId;

/**
 * Tudo o que o fornecedor escreveu no grupo desde `since`, incluindo imagens sem legenda. Junta o que só está no ficheiro
 * importado à mão, de quando a ponte esteve parada; uma mensagem que chegou pelas duas vias conta uma vez.
 */
async function miaMessages(wid: Wid, since: Date | null): Promise<MiaMessage[]> {
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("miaChatJid teamChatJid").lean();
  if (!b?.miaChatJid) return [];
  const [jids, read, chat] = await Promise.all([
    miaTeamJids(wid, b.teamChatJid),
    // Pela hora em que chegou também: uma mensagem antiga recebida com atraso ainda ninguém a viu.
    WhatsAppMessage.find({ workspaceId: wid, chatJid: b.miaChatJid, ...(since ? { $or: [{ at: { $gte: since } }, { receivedAt: { $gte: since } }] } : {}) })
      .select("msgId at receivedAt fromMe senderJid senderName kind text fileName docStatus")
      .lean(),
    CsMiaChat.find({ workspaceId: wid, from: "mia", ...(since ? { at: { $gte: since } } : {}) }).select("at text").lean(),
  ]);
  const team = new Set(jids);
  const out: MiaMessage[] = read
    .filter((m) => !m.fromMe && !team.has(m.senderJid ?? ""))
    .map((m) => ({ msgId: m.msgId, at: m.at, seenAt: m.receivedAt ?? null, kind: m.kind ?? "texto", text: plainText(m.text), file: m.fileName ?? "", docStatus: m.docStatus ?? "" }));
  // Compara-se com o grupo inteiro, para uma mensagem nossa guardada do lado dela não aparecer aqui.
  const stored = read.map((m) => ({ at: m.at, from: "mia", text: `${m.fromMe ? "JEL" : (m.senderName ?? "").replace(/^[~\s]+/, "").trim() || "Participante"}: ${plainText(m.text)}` }));
  const rows = chat.map((c) => ({ at: c.at, from: "mia", text: plainText(c.text) }));
  const repeated = repeatedMessages(rows, stored);
  const seen = new Set(stored.map((m) => miaChatKey(m.at, "mia", m.text)));
  rows.forEach((r, i) => {
    if (!repeated.has(i) && !seen.has(miaChatKey(r.at, "mia", r.text))) out.push({ msgId: `ficheiro:${String(chat[i]._id)}`, at: r.at, seenAt: chat[i]._id.getTimestamp(), kind: "texto", text: r.text });
  });
  return out;
}

export type Contradiction = { msgId: string; at: Date; checkedAt: Date; text: string; ours: string; source: string };
export type RulesState = { pending: MiaMessage[]; late: MiaMessage[]; hold: boolean; contradictions: Contradiction[] };

export async function loadRules(wid: Wid, now = new Date()): Promise<RulesState> {
  await connectToDatabase();
  const [messages, done, open] = await Promise.all([
    miaMessages(wid, RULES_FROM),
    MiaRuleCheck.distinct("msgId", { workspaceId: wid }),
    MiaRuleCheck.find({ workspaceId: wid, kind: "regra", compared: "contradiz", decidedAt: null }).sort({ at: 1 }).lean(),
  ]);
  const pending = uncheckedMessages(messages, done);
  const late = lateMessages(pending, now);
  return {
    pending,
    late,
    hold: holdsSends(late, done.length > 0),
    contradictions: open.map((c) => ({ msgId: c.msgId, at: c.at, checkedAt: c.checkedAt, text: c.text ?? "", ours: c.ours ?? "", source: c.source ?? "" })),
  };
}

type Line = { id: string; ok: boolean; message: string };

/** Grava a comparação de cada mensagem. Gravar outra vez corrige a anterior, menos uma contradição. */
export async function saveRuleChecks(wid: Wid, items: RuleVerdict[], by: string): Promise<Line[]> {
  await connectToDatabase();
  const byId = new Map((await miaMessages(wid, RULES_FROM)).map((m) => [m.msgId, m]));
  const out: Line[] = [];
  for (const v of items) {
    const m = byId.get(v.msgId);
    const c = checkVerdict(v);
    if (!m) out.push({ id: v.msgId, ok: false, message: "Não é uma mensagem da Mia: usar o id de whatsapp_mia_rules_pending." });
    else if (!c.ok) out.push({ id: v.msgId, ok: false, message: c.error });
    else {
      // Uma contradição gravada só sai com a decisão registada: outra execução com a lista antiga não a pode apagar.
      const saved = await MiaRuleCheck.updateOne(
        { workspaceId: wid, msgId: m.msgId, compared: { $ne: "contradiz" } },
        { $set: { ...c.record, at: m.at, text: m.text.slice(0, 4000), by: by.slice(0, 60), checkedAt: new Date() } },
        { upsert: true },
      ).catch((e: { code?: number }) => {
        if (e.code === 11000) return null;
        throw e;
      });
      if (!saved) {
        out.push({ id: v.msgId, ok: false, message: "Já está gravada como contradição e não se altera. Se ainda estiver por decidir, fecha-se em 'decididas', mesmo que tenha sido engano." });
        continue;
      }
      out.push({ id: v.msgId, ok: true, message: c.record.compared === "contradiz" ? "Gravada como contradição: fica à cabeça do controlo até ser decidida." : "Gravada." });
    }
  }
  return out;
}

/** Fecha uma contradição com o que se decidiu. */
export async function decideContradiction(wid: Wid, msgId: string, decision: string): Promise<Line> {
  const text = decision.trim().slice(0, 500);
  if (!text) return { id: msgId, ok: false, message: "Falta 'decisao': que regra fica em vigor e onde ficou escrita." };
  await connectToDatabase();
  const r = await MiaRuleCheck.updateOne({ workspaceId: wid, msgId, compared: "contradiz", decidedAt: null }, { $set: { decision: text, decidedAt: new Date() } });
  return r.modifiedCount ? { id: msgId, ok: true, message: "Contradição fechada." } : { id: msgId, ok: false, message: "Não há nenhuma contradição aberta com este id." };
}

/** Toda a conversa dela, sem limite de dias: a ponte só tem as mensagens recentes, o resto veio do ficheiro exportado. */
export async function miaHistory(wid: Wid): Promise<Answer[]> {
  await connectToDatabase();
  return (await miaMessages(wid, null)).filter((m) => m.text).map((m) => ({ at: m.at, text: m.text }));
}

/** O que ela já respondeu sobre as encomendas ou os rastreios de um pedido. */
export function answersFor(text: string, history: Answer[], limit = 5): Answer[] {
  const about = subjects(text);
  const hits = history.filter((m) => sameSubject(about, m.text));
  return answersAbout(hits, [...about.orders, ...about.tracking, ...about.products], limit).found;
}
