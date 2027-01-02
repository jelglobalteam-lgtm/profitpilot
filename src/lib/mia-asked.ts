import "server-only";
import mongoose from "mongoose";
import { plainText } from "@/lib/cs-case-search";
import { toMiaView } from "@/lib/cs-data";
import { MIA_ASKS, planMiaBatch, queuedMiaIds, reminderText, MIA_REMINDER_HOURS } from "@/lib/cs-mia-batch";
import { connectToDatabase } from "@/lib/db";
import { ASKED_WINDOW_MS, canRestore, heldSince, uncompared, type AskedCheck, type AskedItem, type GroupMessage } from "@/lib/mia-asked-core";
import { CHOICE_WINDOW_MS, NO_CHOICES, itemChoices, type ItemChoices } from "@/lib/mia-item-choice";
import { miaChatKey, repeatedMessages } from "@/lib/mia-chat-bridge";
import { proofBlocks } from "@/lib/mia-proof-core";
import { caseChangesBy, loadTracking, miaSaid } from "@/lib/mia-review";
import { trackingChanges } from "@/lib/mia-review-core";
import { isServerWritten } from "@/lib/whatsapp-outbox-limits";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaMessage, type CsMiaMessageDoc } from "@/models/CsMiaMessage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Leitura do que está por enviar à Mia contra o que já se escreveu no grupo e o que mudou desde então. As gravações estão em mia-asked-save.ts. */

type Wid = mongoose.Types.ObjectId;

export type AskedRow = AskedItem & {
  id: string;
  status: string;
  /** Mensagens do grupo e mudanças por comparar. Com alguma, o pedido fica segurado. */
  blocking: GroupMessage[];
  since: Date | null;
};

export type AskedState = {
  readAt: Date | null;
  /** O que nós escrevemos no grupo. */
  group: GroupMessage[];
  /** O que a Mia escreveu no grupo. */
  mia: GroupMessage[];
  tracking: { at: Date | null; failed: string[] };
  items: AskedRow[];
};

/** Até onde esta leitura vê: o que se gravar como conferido vale até aqui. */
export function seenUntil(s: Pick<AskedState, "group" | "mia" | "items">): Date | null {
  const all = [...s.group.slice(-1), ...s.mia.slice(-1), ...s.items.flatMap((i) => i.blocking)].map((m) => m.at.getTime());
  return all.length ? new Date(Math.max(...all)) : null;
}

/** Quem escreve no grupo da equipa também é o nosso lado no grupo da Mia. */
export async function miaTeamJids(wid: Wid, teamChatJid?: string | null): Promise<string[]> {
  if (!teamChatJid) return [];
  return (await WhatsAppMessage.distinct("senderJid", { workspaceId: wid, chatJid: teamChatJid, fromMe: false })).filter(Boolean);
}

/** O que escrevemos no grupo da Mia: o número da JEL e quem também escreve no grupo da equipa (o Emanuel e a Laura). */
async function ourMessages(wid: Wid, b: { miaChatJid: string; teamChatJid?: string | null }, since: Date): Promise<GroupMessage[]> {
  const team = await miaTeamJids(wid, b.teamChatJid);
  const [read, chat] = await Promise.all([
    WhatsAppMessage.find({ workspaceId: wid, chatJid: b.miaChatJid, at: { $gt: since }, text: { $nin: ["", null] }, $or: [{ fromMe: true }, { senderJid: { $in: team } }] })
      .select("msgId at receivedAt fromMe senderName text")
      .lean(),
    CsMiaChat.find({ workspaceId: wid, from: "emanuel", at: { $gt: since } }).select("at text key").lean(),
  ]);
  const out: GroupMessage[] = read.map((m) => ({
    id: m.msgId,
    msgId: m.msgId,
    at: m.at,
    seenAt: m.receivedAt ?? null,
    from: m.fromMe ? "JEL" : m.senderName || "Equipa",
    text: plainText(m.text),
  }));
  // Só no ficheiro importado à mão, quando a ponte esteve parada: a mesma mensagem lida pela ponte não se repete.
  const stored = out.map((m) => ({ at: m.at, from: "emanuel", text: `${m.from}: ${m.text}` }));
  const rows = chat.map((c) => ({ at: c.at, from: "emanuel", text: plainText(c.text) }));
  const repeated = repeatedMessages(rows, stored);
  const seen = new Set(stored.map((m) => miaChatKey(m.at, "emanuel", m.text)));
  rows.forEach((r, i) => {
    const key = miaChatKey(r.at, "emanuel", r.text);
    if (repeated.has(i) || seen.has(key)) return;
    seen.add(key);
    const named = /^([^:\n]{1,60}): ([\s\S]*)$/.exec(r.text);
    out.push({ id: String(chat[i]._id), msgId: "", at: r.at, seenAt: null, from: named?.[1] ?? "Equipa", text: named?.[2] ?? r.text });
  });
  return out.sort((a, b2) => a.at.getTime() - b2.at.getTime());
}

/** As encomendas em que ela espera que se escolha o artigo. Lê mais atrás do que loadAsked: uma pergunta por responder não caduca. */
export async function loadItemChoices(wid: Wid, now = new Date()): Promise<ItemChoices> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("miaChatJid teamChatJid").lean();
  if (!b?.miaChatJid) return NO_CHOICES;
  const chat = { miaChatJid: b.miaChatJid, teamChatJid: b.teamChatJid };
  const since = new Date(now.getTime() - CHOICE_WINDOW_MS);
  const [ours, hers] = await Promise.all([ourMessages(wid, chat, since), miaSaid(wid, chat, since)]);
  return itemChoices([...hers.map((m) => ({ at: m.at, text: m.text, mia: true })), ...ours.map((m) => ({ at: m.at, text: m.text, mia: false }))]);
}

/** Tudo o que ainda pode seguir para a Mia, com as mensagens do grupo por comparar. */
export async function loadAsked(wid: Wid, now = new Date()): Promise<AskedState> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("miaChatJid teamChatJid lastReadAt").lean();
  if (!b?.miaChatJid) return { readAt: null, group: [], mia: [], tracking: { at: null, failed: [] }, items: [] };
  const [docs, open, group, mia, tracking] = await Promise.all([
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, status: { $in: ["rascunho", "enviada"] }, ...MIA_ASKS }).lean<(CsMiaMessageDoc & { updatedAt?: Date })[]>(),
    WhatsAppOutbox.find({ workspaceId: wid, chatJid: b.miaChatJid, status: { $nin: ["enviada", "cancelada"] } }).lean(),
    ourMessages(wid, { miaChatJid: b.miaChatJid, teamChatJid: b.teamChatJid }, new Date(now.getTime() - ASKED_WINDOW_MS)),
    miaSaid(wid, { miaChatJid: b.miaChatJid, teamChatJid: b.teamChatJid }, new Date(now.getTime() - ASKED_WINDOW_MS)),
    loadTracking(wid),
  ]);
  const plan = planMiaBatch(docs.map(toMiaView), now.getTime(), queuedMiaIds(open.map((o) => ({ status: o.status, miaMessageIds: (o.miaMessageIds ?? []).map(String) }))));
  const byId = new Map(docs.map((d) => [String(d._id), d]));
  const reminders = new Set(plan.reminders.map((m) => m.id));
  const carriers = await WhatsAppOutbox.find({ workspaceId: wid, status: "enviada", miaMessageIds: { $in: plan.reminders.map((m) => new mongoose.Types.ObjectId(m.id)) } })
    .select("miaMessageIds waMsgId sentAt")
    .lean();

  const items: AskedItem[] = [...plan.fresh, ...plan.reminders].map((m) => {
    const d = byId.get(m.id) as CsMiaMessageDoc & { updatedAt?: Date };
    const reminder = reminders.has(m.id);
    const sent = carriers.filter((c) => (c.miaMessageIds ?? []).some((id) => String(id) === m.id));
    const lastSent = sent.reduce((a, c) => Math.max(a, c.sentAt?.getTime() ?? 0), 0);
    const updated = new Date(m.updatedAt);
    return {
      key: `m:${m.id}`,
      text: reminder ? reminderText(m) : m.textEn,
      textPt: m.textPt,
      reminder,
      createdAt: new Date(m.createdAt),
      readyAt: reminder ? new Date(updated.getTime() + MIA_REMINDER_HOURS * 3_600_000) : new Date(m.createdAt),
      sentAt: reminder ? new Date(lastSent || updated) : null,
      carriedBy: sent.map((c) => c.waMsgId ?? "").filter(Boolean),
      check: d.asked as AskedCheck,
      followUp: reminder && Boolean(m.followUp.trim()),
    };
  });
  for (const o of open) {
    // O envio junto e a lista diária têm hora limite e a sua própria regra contra repetições (claimForRun); as que já saíram não se seguram.
    if (isServerWritten(o.kind) || !["por_aprovar", "aprovada", "falhou"].includes(o.status)) continue;
    items.push({
      key: `f:${String(o._id)}`,
      text: plainText(o.text),
      textPt: plainText(o.textPt),
      reminder: false,
      createdAt: o.createdAt,
      readyAt: o.createdAt,
      sentAt: null,
      carriedBy: [],
      check: o.asked as AskedCheck,
    });
  }
  // Um pedido da fila segue os casos dos pedidos que leva.
  const queued = open.flatMap((o) => o.miaMessageIds ?? []);
  const linked = queued.length ? await CsMiaMessage.find({ _id: { $in: queued }, workspaceId: wid }).select("caseId").lean() : [];
  const caseOf = new Map([...docs, ...linked].filter((d) => d.caseId).map((d) => [String(d._id), String(d.caseId)]));
  const casesFor = new Map(open.map((o) => [`f:${String(o._id)}`, (o.miaMessageIds ?? []).map(String)]));
  const cases = await caseChangesBy(wid, [...new Set(caseOf.values())]);
  const statusOf = new Map(open.map((o) => [`f:${String(o._id)}`, o.status as string]));
  return {
    readAt: b.lastReadAt ?? null,
    group,
    mia,
    tracking: { at: tracking.at, failed: tracking.failed },
    items: items.map((i) => {
      const status = statusOf.get(i.key) ?? (i.reminder ? "enviada" : "rascunho");
      // Uma aprovada só volta atrás pelo que se escreveu no grupo: um novo evento do rastreio não desfaz um sim.
      const changes =
        status === "aprovada" ? [] : [...trackingChanges(i.text, tracking.items), ...(casesFor.get(i.key) ?? [i.key.slice(2)]).flatMap((id) => cases.get(caseOf.get(id) ?? "") ?? [])];
      // O que já tem o sim foi visto com o travão ligado (requestOutbox e heldKeys): não se desfaz.
      const blocking = [...uncompared(i, [...group, ...mia, ...changes]), ...(status === "aprovada" ? [] : proofBlocks(i, i.check?.proof))];
      return { ...i, id: i.key.slice(2), status, blocking, since: blocking.length ? heldSince(i, blocking) : null };
    }),
  };
}

/** Chaves do que não pode seguir enquanto não for comparado. */
export async function heldKeys(wid: Wid, now = new Date()): Promise<Set<string>> {
  return heldIn(await loadAsked(wid, now));
}

export function heldIn(state: Pick<AskedState, "items">): Set<string> {
  return new Set(state.items.filter((i) => i.blocking.length).map((i) => i.key));
}

export type AskedResult = "ja_perguntado" | "em_parte" | "corrigido" | "retirado" | "respondido";
const RESULTS: AskedResult[] = ["ja_perguntado", "em_parte", "corrigido", "retirado", "respondido"];

export type RemovedAsk = {
  key: string;
  result: AskedResult;
  /** Continua na lista, com outro texto. */
  part: boolean;
  textPt: string;
  reason: string;
  at: string;
  /** A mensagem do grupo que levou à alteração; null quando foi o rastreio ou o caso. */
  group: { from: string; at: string | null; text: string } | null;
  /** Já não se repõe quando a Mia respondeu ou o pedido voltou a seguir. */
  canRestore: boolean;
};

/** O que a Mia respondeu sai muitas vezes por dia: mostra-se só o recente. */
const ANSWERED_MS = 2 * 86_400_000;

/** Só o que se mostra: o resto da comparação (o texto em inglês de antes, as provas) pesa e aqui não se usa. */
const SHOWN = "asked.result asked.at asked.reason asked.group asked.before.textPt asked.before.status";

/** Pedidos por aprovar que foram corrigidos ou retirados, com o motivo, para quem aprova o ver e os poder repor. */
export async function removedAsks(wid: Wid, now = new Date()): Promise<RemovedAsk[]> {
  const recent = { workspaceId: wid, "asked.result": { $in: RESULTS }, "asked.at": { $gt: new Date(now.getTime() - ASKED_WINDOW_MS) } };
  const [asks, queue] = await Promise.all([
    CsMiaMessage.find({ ...recent, deletedAt: null }).select(`status ${SHOWN}`).lean(),
    WhatsAppOutbox.find(recent).select(`status miaMessageIds ${SHOWN}`).lean(),
  ]);
  // Os pedidos que foram com uma mensagem da fila repõem-se com ela.
  const inQueue = new Set(queue.flatMap((o) => (o.miaMessageIds ?? []).map(String)));
  const view = (key: string, status: string, a: NonNullable<(typeof asks)[number]["asked"]>): RemovedAsk => ({
    key,
    result: a.result as AskedResult,
    part: a.result === "em_parte" || a.result === "corrigido",
    textPt: plainText((a.before as { textPt?: unknown } | null)?.textPt),
    reason: a.reason ?? "",
    at: a.at ? a.at.toISOString() : "",
    group: a.group?.text ? { from: a.group.from ?? "", at: a.group.at ? a.group.at.toISOString() : null, text: a.group.text } : null,
    canRestore: canRestore(key, a.result, status, (a.before as { status?: string } | null)?.status),
  });
  return [
    ...asks.filter((m) => m.asked && !inQueue.has(String(m._id))).map((m) => view(`m:${String(m._id)}`, m.status, m.asked!)),
    ...queue.filter((o) => o.asked).map((o) => view(`f:${String(o._id)}`, o.status, o.asked!)),
  ]
    // Um pedido corrigido que já seguiu, ou um retirado que a rotina reabriu, já não é uma alteração por ver.
    .filter((r) => r.result === "ja_perguntado" || r.result === "em_parte" || r.canRestore)
    .filter((r) => r.result !== "respondido" || now.getTime() - Date.parse(r.at) < ANSWERED_MS)
    .sort((a, b) => b.at.localeCompare(a.at));
}
