import "server-only";
import mongoose from "mongoose";
import { plainText } from "@/lib/cs-case-search";
import { connectToDatabase } from "@/lib/db";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import type { GroupMessage } from "@/lib/mia-asked-core";
import { miaChatKey, repeatedMessages } from "@/lib/mia-chat-bridge";
import { caseChanges, citedOrders, isMiaInvoice, mergeTracking, miaAfterQuestion, type CitedOrder, type MiaNews, type TrackedOrder } from "@/lib/mia-review-core";
import { CsCase } from "@/models/CsCase";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { Order } from "@/models/Order";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";

/** Leitura do que muda à volta de um pedido à Mia por enviar: o que ela escreve, o rastreio e o caso. */

type Wid = mongoose.Types.ObjectId;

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

type OpenQuestion = { _id: Wid; orderNumber?: string | null; decisionQuestion?: string | null; decision?: string | null; updatedAt?: Date | null };

/** Perguntas por decidir em que a Mia escreveu sobre a encomenda depois de o caso ser atualizado. */
export async function miaAfterQuestions(wid: Wid, cases: OpenQuestion[]): Promise<Map<string, MiaNews>> {
  const open = cases.filter((c) => c.decisionQuestion?.trim() && !c.decision && c.updatedAt);
  const b = open.length ? await WhatsAppBridge.findOne({ key: "default", workspaceId: wid }).select("miaChatJid teamChatJid").lean() : null;
  if (!b?.miaChatJid) return new Map();
  const since = new Date(Math.min(...open.map((c) => (c.updatedAt as Date).getTime())));
  const mia = await miaSaid(wid, { miaChatJid: b.miaChatJid, teamChatJid: b.teamChatJid }, since);
  return new Map(
    open.flatMap((c) => {
      const news = miaAfterQuestion({ orderNumber: c.orderNumber ?? "", question: c.decisionQuestion ?? "", decision: c.decision ?? "", updatedAt: c.updatedAt ?? null }, mia);
      return news ? [[String(c._id), news] as const] : [];
    }),
  );
}

export async function caseChangesBy(wid: Wid, ids: string[]): Promise<Map<string, GroupMessage[]>> {
  if (!ids.length) return new Map();
  const rows = await CsCase.find({ _id: { $in: ids }, workspaceId: wid }).select("status updatedAt lastCustomerEmailAt").lean<{ _id: Wid; status: string; updatedAt?: Date; lastCustomerEmailAt?: Date | null }[]>();
  return new Map(rows.map((c) => [String(c._id), caseChanges({ id: String(c._id), status: c.status, updatedAt: c.updatedAt ?? null, lastCustomerEmailAt: c.lastCustomerEmailAt ?? null })]));
}

export type Tracking = { at: Date | null; failed: string[]; items: TrackedOrder[] };

export async function loadTracking(wid: Wid): Promise<Tracking> {
  const cov = await CsMiaCoverage.findOne({ workspaceId: wid }).select("asksTracking").lean<{ asksTracking?: Partial<Tracking> } | null>();
  const t = cov?.asksTracking;
  return { at: t?.at ?? null, failed: t?.failed ?? [], items: t?.items ?? [] };
}

const EVERY_MS = 30 * 60_000;
/** Cada encomenda é um pedido à PrimeFlow: um travão contra uma lista fora do normal. */
const MAX_ORDERS = 40;

/** Lê na PrimeFlow as encomendas dos pedidos por aprovar. false = ainda não era hora ou não há nada por aprovar. */
export async function refreshAsksTracking(workspaceId: string, now = new Date()): Promise<boolean> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const prev = await loadTracking(wid);
  if (prev.at && now.getTime() - prev.at.getTime() < EVERY_MS) return false;
  const { loadAsked } = await import("@/lib/mia-asked");
  const cited = new Map<string, CitedOrder>();
  for (const i of (await loadAsked(wid, now)).items) for (const c of i.status === "aprovada" ? [] : citedOrders(i.text)) cited.set(`${c.store}|${c.order}`, c);
  const wanted = [...cited.values()];
  if (!wanted.length) return false;
  const { partsOfShopifyOrder } = await import("@/lib/primeflow");
  const items: TrackedOrder[] = [];
  const failed: string[] = wanted.slice(MAX_ORDERS).map((c) => c.order);
  for (const c of wanted.slice(0, MAX_ORDERS)) {
    const before = prev.items.find((t) => t.store === c.store && t.order === c.order);
    const parts = await readParts(wid, c, partsOfShopifyOrder).catch(() => null);
    if (parts) items.push(mergeTracking(before, { store: c.store, order: c.order, parts }, now));
    else {
      failed.push(c.order);
      if (before) items.push(before);
    }
  }
  await CsMiaCoverage.updateOne({ workspaceId: wid }, { $set: { asksTracking: { at: now, failed, items } } }, { upsert: true });
  if (failed.length) throw new Error(`por ler na PrimeFlow: ${failed.map((n) => `#${n}`).join(", ")}`);
  return true;
}

async function readParts(wid: Wid, c: CitedOrder, read: (id: number) => Promise<{ parts: { number: string; status: string; tracking: string; localTracking: string; lastUpdate: string }[]; complete: boolean }>) {
  const store = await Store.findOne({ workspaceId: wid, shopDomain: SHOP_BY_STORE[c.store] ?? "-" }).select("_id").lean();
  const order = store && (await Order.findOne({ workspaceId: wid, storeId: store._id, name: { $in: [`#${c.order}`, c.order] } }).select("shopifyId").lean());
  const id = Number(/\d+$/.exec(order?.shopifyId ?? "")?.[0]);
  if (!id) return null;
  const r = await read(id);
  // Uma resposta vazia ou a meio não é uma mudança.
  if (!r.complete || !r.parts.length) return null;
  return r.parts.map((p) => ({ number: p.number, state: [p.status, p.tracking, p.localTracking, p.lastUpdate].filter(Boolean).join(" · ") }));
}
