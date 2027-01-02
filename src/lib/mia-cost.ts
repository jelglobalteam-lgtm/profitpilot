import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { amountConfirmed, eur } from "@/lib/cost-guard-core";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import { connectToDatabase } from "@/lib/db";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { loadAsked, type AskedRow } from "@/lib/mia-asked";
import { ASKED_WAIT } from "@/lib/mia-asked-core";
import { parseCostAsk, reshipPayments, RESHIP_PAID_TAG, type CostCheck, type PaidOrder } from "@/lib/mia-cost-core";
import { roleRank } from "@/lib/rbac";
import { normalizeShopDomain } from "@/lib/shopify";
import { canAccessStore } from "@/lib/store-access";
import { loadStores, runOnStore } from "@/lib/store-gql";
import { carryChecks, decideOutbox, requestOutbox } from "@/lib/whatsapp-outbox";
import { CsCase } from "@/models/CsCase";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { MiaCostAuthorization } from "@/models/MiaCostAuthorization";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Autorizar na app o custo de um pedido à Mia. As regras estão em mia-cost-core.ts; aqui lê-se, confere-se e grava-se. */

type Wid = mongoose.Types.ObjectId;
type Actor = Pick<CurrentUser, "id" | "role" | "storeAccess">;

const QUERY = `query($name: String!, $paid: String!) {
  original: orders(first: 5, query: $name) { nodes { name customer { id } } }
  paid: orders(first: 100, query: $paid, sortKey: CREATED_AT, reverse: true) { nodes {
    id name createdAt tags test cancelledAt sourceName displayFinancialStatus customer { id }
    totalReceivedSet { shopMoney { amount currencyCode } } totalRefundedSet { shopMoney { amount } }
    transactions(first: 10) { kind status gateway manualPaymentGateway test amountSet { shopMoney { amount } } }
    lineItems(first: 5) { nodes { title product { id } } }
  } }
}`;
type Found = { data?: { original?: { nodes: { name: string; customer: { id: string } | null }[] }; paid?: { nodes: PaidOrder[] } } };

/** Uma autorização cuja mensagem foi cancelada sem a ponte a levar, ou que nunca chegou à fila, liberta o pagamento. */
async function releaseUnused(paymentKeys: string[], now: Date): Promise<void> {
  const open = await MiaCostAuthorization.find({ paymentKey: { $in: paymentKeys } }).select("at").lean();
  for (const a of open) {
    const row = await WhatsAppOutbox.findOne({ "cost.app.authId": String(a._id) }).select("status claimedAt").lean();
    const lost = !row && now.getTime() - a.at.getTime() > 10 * 60_000;
    if (lost || (row?.status === "cancelada" && !row.claimedAt)) await release(a._id, lost ? "Não chegou à fila." : "A mensagem foi cancelada antes de seguir.");
  }
}

const release = (id: Wid, why: string) =>
  MiaCostAuthorization.updateOne({ _id: id }, { $unset: { paymentKey: 1 }, $set: { releasedAt: new Date(), releasedWhy: why.slice(0, 300) } });

const keyOf = (shop: string, orderId: string) => `${shop}|${orderId}`;

/** O custo que o pedido aceita e se o cliente já o pagou. Sem pagamento por usar, `why` diz porque só o Emanuel o autoriza. */
export async function checkCost(wid: Wid, item: Pick<AskedRow, "id" | "text" | "textPt">, now = new Date()): Promise<CostCheck & { storeKey: string; storeId: string }> {
  await connectToDatabase();
  const parsed = parseCostAsk(item.text, item.textPt);
  const doc = await CsMiaMessage.findOne({ _id: item.id, workspaceId: wid }).select("caseId").lean();
  const c = doc?.caseId ? await CsCase.findOne({ _id: doc.caseId, workspaceId: wid }).select("store orderNumber").lean() : null;
  const storeKey = c?.store ?? "";
  const base = { store: CS_STORE_LABEL[storeKey as CsStoreKey] ?? "", storeKey, storeId: "", orders: parsed.orders, maxEur: parsed.maxEur, what: parsed.ask?.what ?? "", payment: null };
  const ask = parsed.ask;
  if (!ask) return { ...base, why: parsed.why };
  // A loja vem do caso: o mesmo número de encomenda existe em mais do que uma.
  const shop = SHOP_BY_STORE[storeKey];
  if (!shop || !new RegExp(`(?<!\\d)${ask.order}(?!\\d)`).test(String(c?.orderNumber ?? ""))) return { ...base, why: "O pedido não está ligado ao caso desta encomenda." };
  const store = (await loadStores()).find((s) => normalizeShopDomain(s.shopDomain ?? "") === shop && String(s.workspaceId) === String(wid));
  if (!store) return { ...base, why: "A loja não está ligada à app." };
  const at = { ...base, storeId: String(store._id) };
  const r = (await Promise.race([
    runOnStore(store, QUERY, { name: `name:#${ask.order}`, paid: `tag:${RESHIP_PAID_TAG}` }).catch(() => null),
    // O aviso corre na leitura do WhatsApp: um Shopify parado não a pode prender.
    new Promise((done) => setTimeout(done, 10_000, null)),
  ])) as Found | null;
  if (!r?.data?.original || !r.data.paid) return { ...at, why: "O Shopify não respondeu, e não se conseguiu ver se o cliente pagou." };
  const customer = r.data.original.nodes.find((o) => o.name === `#${ask.order}`)?.customer?.id;
  const payments = reshipPayments(r.data.paid.nodes, ask.order, customer, ask.maxEur);
  if (!payments.length) return { ...at, why: "Não há um pagamento do cliente para este novo envio." };

  // Um custo desta encomenda já autorizado por palavras pode ter usado o pagamento: aí decide ele.
  const spoken = await WhatsAppOutbox.exists({ workspaceId: wid, status: { $ne: "cancelada" }, "cost.orders": ask.order, "cost.app": null });
  if (spoken) return { ...at, why: "Já há um custo autorizado para esta encomenda noutra mensagem." };
  await releaseUnused(payments.map((p) => keyOf(shop, p.id)), now);
  const used = new Set((await MiaCostAuthorization.find({ paymentKey: { $in: payments.map((p) => keyOf(shop, p.id)) } }).select("paymentKey").lean()).map((a) => a.paymentKey));
  const payment = payments.find((p) => !used.has(keyOf(shop, p.id))) ?? null;
  return { ...at, payment, why: payment ? "" : "O pagamento do cliente já serviu para outra autorização." };
}

/** Quem pode carregar no botão. O limite verdadeiro é o pagamento do cliente: com uma só conta, o papel não distingue ninguém. */
function actorError(user: Actor, c: { storeId: string }): string | null {
  return roleRank(user.role) >= roleRank("editor") && canAccessStore(user.storeAccess, c.storeId) ? null : "A sua conta não pode autorizar custos desta loja.";
}

const CHANGED = "O pedido mudou desde que abriu a página, e nada foi enviado. Atualize a página.";

async function heldDraft(wid: Wid, id: string) {
  const asked = await loadAsked(wid);
  return { asked, item: asked.items.find((i) => i.key === `m:${id}`) ?? null };
}

export type CostView = CostCheck & { error?: string };

/** Para o ecrã: o custo e se se pode autorizar já. */
export async function viewMiaCost(wid: Wid, user: Actor, id: string): Promise<CostView | { error: string }> {
  const { item } = await heldDraft(wid, id);
  if (!item) return { error: CHANGED };
  const c = await checkCost(wid, item);
  const view: CostView = { store: c.store, orders: c.orders, maxEur: c.maxEur, what: c.what, payment: c.payment, why: c.why };
  const bad = c.payment ? actorError(user, c) : null;
  return bad ? { ...view, error: bad } : view;
}

/** Autoriza o custo e põe a mensagem a seguir para a Mia. Volta a conferir tudo; se algo falhar, nada segue e o pagamento fica livre. */
export async function authorizeMiaCost(wid: Wid, user: Actor, input: { id: string; text: string; textPt: string; amount: string }): Promise<{ ok?: boolean; error?: string }> {
  const { asked, item } = await heldDraft(wid, input.id);
  if (!item || item.text !== input.text || item.textPt !== input.textPt) return { error: CHANGED };
  if (item.blocking.length) return { error: `${ASKED_WAIT} Tente depois de estar conferido.` };
  const c = await checkCost(wid, item);
  if (!c.payment || c.maxEur === null) return { error: `${c.why} Só o Emanuel pode autorizar este custo, por escrito, na conversa com o Chefe.` };
  const bad = actorError(user, c);
  if (bad) return { error: bad };
  if (!amountConfirmed(input.amount, c.maxEur)) return { error: `Para autorizar, escreva o valor: ${eur(c.maxEur)}.` };

  // O índice único é que impede dois usos do mesmo pagamento: tem de existir antes da primeira gravação.
  await MiaCostAuthorization.createIndexes();
  const at = new Date();
  const authId = new mongoose.Types.ObjectId();
  try {
    await MiaCostAuthorization.create({
      _id: authId, workspaceId: wid, miaMessageId: new mongoose.Types.ObjectId(item.id), text: item.text, store: c.storeKey, order: c.orders[0], what: c.what, maxEur: c.maxEur,
      payment: { ...c.payment, at: new Date(c.payment.at) }, accountId: new mongoose.Types.ObjectId(user.id), accountRole: user.role, at,
      paymentKey: keyOf(SHOP_BY_STORE[c.storeKey], c.payment.id),
    });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return { error: "O pagamento do cliente já serviu para outra autorização." };
    throw e;
  }
  const made = await requestOutbox({
    workspaceId: wid, text: item.text, textPt: item.textPt, requestedBy: "app", reason: `Novo envio pago pelo cliente na ${c.payment.name}`, miaMessageIds: [item.id],
    appCost: { maxEur: c.maxEur, what: c.what, orders: c.orders, app: { authId: String(authId), at, payment: c.payment.name } },
  });
  if (!made.ok) {
    await release(authId, made.error);
    return { error: made.error };
  }
  await carryChecks(asked, new Set([item.key]), made.id);
  const done = await decideOutbox(wid, made.id, user.id, true, { amount: input.amount }, "custo_app");
  if (done.ok) return done;
  const undone = await decideOutbox(wid, made.id, user.id, false);
  if (undone.ok) await release(authId, done.error ?? "Não foi aprovada.");
  return done;
}
