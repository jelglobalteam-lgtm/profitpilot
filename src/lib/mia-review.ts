import "server-only";
import mongoose from "mongoose";
import { heldForMia } from "@/lib/cs-case-groups";
import { plainText } from "@/lib/cs-case-search";
import { connectToDatabase } from "@/lib/db";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { ASKED_WINDOW_MS, type GroupMessage } from "@/lib/mia-asked-core";
import { miaChatKey, repeatedMessages } from "@/lib/mia-chat-bridge";
import { caseChanges, citedOrders, isMiaInvoice, lastChecked, mergeTracking, miaAfterQuestion, partCited, type CitedOrder, type MiaNews, type TrackedOrder } from "@/lib/mia-review-core";
import { goodsParts } from "@/lib/shipping-protection";
import { CsCase } from "@/models/CsCase";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { Order } from "@/models/Order";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Leitura do que muda à volta de um pedido à Mia por enviar: o que ela escreve, o rastreio e o caso. */

type Wid = mongoose.Types.ObjectId;
const DAY_MS = 86_400_000;

/** O que o fornecedor escreveu no grupo, incluindo legendas de imagens, sem as faturas. */
export async function miaSaid(wid: Wid, b: { miaChatJid: string; teamChatJid?: string | null }, since: Date): Promise<GroupMessage[]> {
  // Sem o grupo da equipa não se sabe quem é do nosso lado.
  if (!b.teamChatJid) return [];
  const team = (await WhatsAppMessage.distinct("senderJid", { workspaceId: wid, chatJid: b.teamChatJid, fromMe: false })).filter(Boolean);
  const [read, chat] = await Promise.all([
    WhatsAppMessage.find({ workspaceId: wid, chatJid: b.miaChatJid, at: { $gt: since }, text: { $nin: ["", null] }, fromMe: { $ne: true }, senderJid: { $nin: team } })
      .select("msgId at receivedAt senderName text")
      .lean(),
    CsMiaChat.find({ workspaceId: wid, from: "mia", at: { $gt: since } }).select("at text").lean(),
  ]);
  const out: GroupMessage[] = read.map((m) => ({ id: m.msgId, msgId: m.msgId, at: m.at, seenAt: m.receivedAt ?? null, from: (m.senderName ?? "").replace(/^[~\s]+/, "").trim() || "Mia", text: plainText(m.text), kind: "mia" }));
  // Só no ficheiro importado à mão, quando a ponte esteve parada.
  const stored = out.map((m) => ({ at: m.at, from: "mia", text: `${m.from}: ${m.text}` }));
  const rows = chat.map((c) => ({ at: c.at, from: "mia", text: plainText(c.text) }));
  const repeated = repeatedMessages(rows, stored);
  const seen = new Set(stored.map((m) => miaChatKey(m.at, "mia", m.text)));
  rows.forEach((r, i) => {
    const key = miaChatKey(r.at, "mia", r.text);
    if (repeated.has(i) || seen.has(key)) return;
    seen.add(key);
    out.push({ id: String(chat[i]._id), msgId: "", at: r.at, seenAt: chat[i]._id.getTimestamp(), from: "Mia", text: r.text, kind: "mia" });
  });
  return out.filter((m) => !isMiaInvoice(m.text)).sort((a, z) => a.at.getTime() - z.at.getTime());
}

type OpenQuestion = { _id: Wid; orderNumber?: unknown; decisionQuestion?: unknown; proposedReply?: unknown; status?: string; timeline?: { at?: Date | string | null; summary?: unknown; text?: unknown }[]; decision?: string | null; updatedAt?: Date | null; questionSeen?: { text?: string | null; at?: Date | null } | null };

/** Os campos que miaAfterQuestions precisa de ler. */
export const QUESTION_FIELDS = "orderNumber status decisionQuestion proposedReply decision updatedAt questionSeen lauraAsk timeline.at timeline.summary timeline.text";
const TO_DECIDE: ("para_aprovar" | "escalar" | "reembolso")[] = ["para_aprovar", "escalar", "reembolso"];
/** O que se pede ao Emanuel: a pergunta ou, num caso por aprovar sem pergunta, a resposta proposta. */
const asked = (c: OpenQuestion) => plainText(c.decisionQuestion).trim() ? plainText(c.decisionQuestion) : TO_DECIDE.some((s) => s === c.status) ? plainText(c.proposedReply) : "";

/** updatedAt também muda com um anexo ou um pedido enviado à Mia: vale a hora em que a app viu esta pergunta pela primeira vez. */
const writtenAt = (c: OpenQuestion, question: string) => (c.questionSeen?.at && c.questionSeen.text === question ? c.questionSeen.at : (c.updatedAt ?? null));

/** Regista a hora das perguntas novas ou reescritas. Corre a cada leitura do grupo. */
export async function noteQuestions(wid: Wid): Promise<void> {
  const rows = await CsCase.find({ workspaceId: wid, deletedAt: null, decision: null, $or: [{ decisionQuestion: /\S/ }, { status: { $in: TO_DECIDE }, proposedReply: /\S/ }] }).select("status decisionQuestion proposedReply updatedAt questionSeen").lean<OpenQuestion[]>();
  for (const c of rows) {
    const text = asked(c);
    if (!c.updatedAt || c.questionSeen?.text === text) continue;
    await CsCase.updateOne({ _id: c._id, workspaceId: wid, updatedAt: c.updatedAt }, { $set: { questionSeen: { text, at: c.updatedAt } } }, { timestamps: false });
  }
}

/** Casos por decidir em que a Mia escreveu sobre a encomenda depois de a pergunta (ou a resposta proposta) ser escrita e conferida. */
export async function miaAfterQuestions(
  wid: Wid,
  cases: OpenQuestion[],
  now = new Date(),
  /** O que a Mia escreveu nos últimos ASKED_WINDOW_MS, se quem chama já o está a ler (loadAsked): evita outra leitura igual. */
  recent?: Promise<{ mia: GroupMessage[] }>,
): Promise<Map<string, MiaNews>> {
  const open = cases.flatMap((c) => {
    const question = asked(c);
    const written = question.trim() && !c.decision ? writtenAt(c, question) : null;
    const checked = lastChecked(c.timeline ?? [], now);
    const since = written && checked && checked > written ? checked : written;
    return since ? [{ id: String(c._id), orderNumber: plainText(c.orderNumber), question, decision: "", since }] : [];
  });
  const b = open.length ? await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("miaChatJid teamChatJid").lean() : null;
  if (!b?.miaChatJid) return new Map();
  // Um dia antes: uma mensagem pode ser lida pela ponte horas depois de escrita.
  const since = new Date(Math.min(...open.map((c) => c.since.getTime())) - DAY_MS);
  const covered = recent && since.getTime() >= now.getTime() - ASKED_WINDOW_MS;
  const mia = covered ? (await recent).mia.filter((m) => m.at > since) : await miaSaid(wid, { miaChatJid: b.miaChatJid, teamChatJid: b.teamChatJid }, since);
  return new Map(
    open.flatMap((c) => {
      const news = miaAfterQuestion(c, mia);
      return news ? [[c.id, news] as const] : [];
    }),
  );
}

/** Casos que ainda não se mostram ao Emanuel: falta conferir o que a Mia escreveu. Se não se conseguir ler, mostram-se todos. */
export async function heldCases(wid: Wid, cases: OpenQuestion[], recent?: Promise<{ mia: GroupMessage[] }>): Promise<Set<string>> {
  try {
    const news = await miaAfterQuestions(wid, cases, new Date(), recent);
    return new Set(cases.filter((c) => heldForMia({ status: c.status ?? "", decision: c.decision ?? null, decisionQuestion: plainText(c.decisionQuestion), miaNews: news.get(String(c._id)) })).map((c) => String(c._id)));
  } catch (e) {
    console.error("[atendimento] casos por conferir com a Mia:", e);
    return new Set();
  }
}

export async function caseChangesBy(wid: Wid, ids: string[]): Promise<Map<string, GroupMessage[]>> {
  if (!ids.length) return new Map();
  const rows = await CsCase.find({ _id: { $in: ids }, workspaceId: wid }).select("status updatedAt lastCustomerEmailAt").lean<{ _id: Wid; status: string; updatedAt?: Date; lastCustomerEmailAt?: Date | null }[]>();
  return new Map(rows.map((c) => [String(c._id), caseChanges({ id: String(c._id), status: c.status, updatedAt: c.updatedAt ?? null, lastCustomerEmailAt: c.lastCustomerEmailAt ?? null })]));
}

export type Tracking = { startedAt: Date | null; at: Date | null; failed: string[]; items: TrackedOrder[] };

export async function loadTracking(wid: Wid): Promise<Tracking> {
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).select("asksTracking").lean<{ asksTracking?: Partial<Tracking> } | null>();
  const t = cov?.asksTracking;
  return { startedAt: t?.startedAt ?? null, at: t?.at ?? null, failed: t?.failed ?? [], items: t?.items ?? [] };
}

const EVERY_MS = 30 * 60_000;
/** Cada encomenda é um pedido à PrimeFlow, na mesma execução das outras leituras: o que não couber fica para a seguinte. */
const MAX_ORDERS = 40;
const BUDGET_MS = 15_000;

/** Lê na PrimeFlow as encomendas dos pedidos por aprovar. false = ainda não era hora ou não há nada por aprovar. */
export async function refreshAsksTracking(workspaceId: string, now = new Date()): Promise<boolean> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const prev = await loadTracking(wid);
  if (prev.startedAt && now.getTime() - prev.startedAt.getTime() < EVERY_MS) return false;
  const { loadAsked } = await import("@/lib/mia-asked");
  const cited = new Map<string, CitedOrder>();
  for (const i of (await loadAsked(wid, now)).items) for (const c of i.status === "aprovada" ? [] : citedOrders(i.text)) cited.set(`${c.store}|${c.order}`, c);
  if (!cited.size) {
    if (prev.failed.length) await CsMiaCoverage.updateOne({ workspaceId: wid }, { $set: { "asksTracking.failed": [] } });
    return false;
  }
  // Antes de ler: se a execução for cortada a meio, a seguinte não recomeça logo.
  await CsMiaCoverage.updateOne({ workspaceId: wid }, { $set: { "asksTracking.startedAt": now } }, { upsert: true });
  const { partsOfShopifyOrder } = await import("@/lib/primeflow");
  // Primeiro as que nunca se tentaram, depois as tentadas há mais tempo: cada tentativa, mesmo falhada, vai para o fim da lista.
  const place = (c: CitedOrder) => prev.items.findIndex((t) => t.store === c.store && t.order === c.order);
  const wanted = [...cited.values()].sort((a, b) => place(a) - place(b));
  const beforeOf = (c: CitedOrder): TrackedOrder => prev.items[place(c)] ?? { store: c.store, order: c.order, parts: [] };
  const started = Date.now();
  const tried: TrackedOrder[] = [];
  const failed: string[] = [];
  let error = "";
  for (const [n, c] of wanted.entries()) {
    if (error || n >= MAX_ORDERS || Date.now() - started >= BUDGET_MS) break;
    const before = beforeOf(c);
    let parts: Awaited<ReturnType<typeof readParts>> = null;
    try {
      parts = await readParts(wid, c, partsOfShopifyOrder);
    } catch (e) {
      // A PrimeFlow não respondeu: não se insiste nas outras.
      error = e instanceof Error ? e.message : "erro";
    }
    if (!parts) failed.push(c.order);
    tried.push(parts ? mergeTracking(before.parts.length ? before : undefined, { store: c.store, order: c.order, parts }, now) : before);
    const waiting = wanted.slice(n + 1);
    // Grava-se a cada leitura: uma execução cortada a meio não perde o que já leu.
    await CsMiaCoverage.updateOne(
      { workspaceId: wid },
      { $set: { "asksTracking.failed": [...failed, ...waiting.map((w) => w.order)], "asksTracking.items": [...waiting.filter((w) => place(w) >= 0).map(beforeOf), ...tried], ...(parts ? { "asksTracking.at": now } : {}) } },
    );
  }
  if (error) throw new Error(`${error} (por ler: ${wanted.slice(tried.length).map((c) => c.order).concat(failed).map((n) => `#${n}`).join(", ")})`);
  return tried.length > failed.length;
}

async function shopifyIdOf(wid: Wid, c: CitedOrder): Promise<number | null> {
  const store = await Store.findOne({ workspaceId: wid, shopDomain: SHOP_BY_STORE[c.store] ?? "-" }).select("_id").lean();
  const order = store && (await Order.findOne({ workspaceId: wid, storeId: store._id, name: { $in: [`#${c.order}`, c.order] } }).select("shopifyId").lean());
  return Number(/\d+$/.exec(order?.shopifyId ?? "")?.[0]) || null;
}

/** Os artigos das partes de que se fala, pelos nomes que a PrimeFlow lhes dá. null = a encomenda não se conseguiu ler. */
export async function itemsOfOrder(wid: Wid, c: CitedOrder): Promise<string[] | null> {
  const id = await shopifyIdOf(wid, c);
  if (!id) return null;
  const { partsOfShopifyOrder } = await import("@/lib/primeflow");
  const { parts } = await partsOfShopifyOrder(id);
  const mine = goodsParts(parts).filter((p) => partCited(p.number, c));
  return [...new Set(mine.map((p) => p.item))];
}

async function readParts(wid: Wid, c: CitedOrder, read: (id: number) => Promise<{ parts: { number: string; status: string; tracking: string; localTracking: string; lastUpdate: string }[]; complete: boolean }>) {
  const id = await shopifyIdOf(wid, c);
  if (!id) return null;
  const r = await read(id);
  // Uma resposta vazia ou a meio não é uma mudança.
  if (!r.complete || !r.parts.length) return null;
  return r.parts.map((p) => ({ number: p.number, state: [p.status, p.tracking, p.localTracking, p.lastUpdate].filter(Boolean).join(" · ") }));
}
