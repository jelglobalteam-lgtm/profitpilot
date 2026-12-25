import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { storedCompensationSealed } from "@/lib/compensation-hold";
import { assertNotPaused } from "@/lib/automation-pause";
import { runCompensation, type CompCase, type CompDeps, type CompOrder, type CompOutcome, type ShopResult } from "@/lib/compensation-run-core";
import { SHOP_BY_STORE, type StoreGql } from "@/lib/mail/case-send";
import { compensationKindAliases, normalizeCompensationKind } from "@/lib/cs-compensation";

type Json = Record<string, unknown>;
type Money = { shopMoney: { amount: string } };
const n = (m: Money | null | undefined) => Number(m?.shopMoney?.amount ?? 0);
const oid = (id: string) => new mongoose.Types.ObjectId(id);

const ORDER = `query($q: String!) { orders(first: 5, query: $q) { nodes {
  id name email currencyCode cancelledAt displayFulfillmentStatus customer { id }
  currentSubtotalPriceSet { shopMoney { amount } } totalReceivedSet { shopMoney { amount } } totalRefundedSet { shopMoney { amount } }
  disputes { status }
  refunds { id createdAt note totalRefundedSet { shopMoney { amount } } }
  transactions { id kind status gateway amountSet { shopMoney { amount } } parentTransaction { id } }
} } }`;

type OrderNode = {
  id: string; name: string; email: string | null; currencyCode: string; cancelledAt: string | null;
  displayFulfillmentStatus: string; customer: { id: string } | null;
  currentSubtotalPriceSet: Money; totalReceivedSet: Money; totalRefundedSet: Money;
  disputes: Array<{ status: string }>;
  refunds: Array<{ id: string; createdAt: string; note: string | null; totalRefundedSet: Money }>;
  transactions: Array<{ id: string; kind: string; status: string; gateway: string; amountSet: Money; parentTransaction: { id: string } | null }>;
};

export function toOrder(x: OrderNode): CompOrder {
  const live = x.transactions.filter((t) => t.status === "SUCCESS" || t.status === "PENDING");
  const pendingRefunds = live.filter((t) => t.kind === "REFUND").reduce((s, t) => s + n(t.amountSet), 0);
  return {
    id: x.id,
    name: x.name,
    email: x.email ?? "",
    currency: x.currencyCode,
    customerId: x.customer?.id ?? null,
    cancelled: Boolean(x.cancelledAt),
    fulfilled: x.displayFulfillmentStatus !== "UNFULFILLED",
    openDispute: (x.disputes ?? []).some((d) => /NEEDS_RESPONSE|UNDER_REVIEW/i.test(d.status)),
    itemsPaid: n(x.currentSubtotalPriceSet),
    received: n(x.totalReceivedSet),
    // Um reembolso ainda PENDING já conta como feito.
    refunded: Math.max(n(x.totalRefundedSet), pendingRefunds),
    refunds: x.refunds.map((r) => ({ id: r.id, amount: n(r.totalRefundedSet), createdAt: new Date(r.createdAt), note: r.note ?? "" })),
    sales: x.transactions
      .filter((t) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS")
      .map((t) => ({
        id: t.id,
        gateway: t.gateway,
        amount: n(t.amountSet),
        refunded: live.filter((r) => r.kind === "REFUND" && r.parentTransaction?.id === t.id).reduce((s, r) => s + n(r.amountSet), 0),
      })),
  };
}

type GqlResponse = { data?: Record<string, Json | null>; errors?: Array<{ message: string; extensions?: { code?: string } }> };

async function mutate(run: () => Promise<unknown>, pick: (d: Record<string, Json | null>) => { id?: string; errors: Array<{ message: string }> }): Promise<ShopResult> {
  let res: GqlResponse;
  try {
    res = (await run()) as GqlResponse;
  } catch (e) {
    return { ok: false, certain: false, error: e instanceof Error ? e.message : "sem resposta" };
  }
  if (res?.errors?.length) {
    // Um erro interno da Shopify não garante que nada foi feito.
    const internal = res.errors.some((e) => /INTERNAL|TIMEOUT/i.test(e.extensions?.code ?? ""));
    return { ok: false, certain: !internal, error: res.errors[0].message };
  }
  if (!res?.data) return { ok: false, certain: false, error: "resposta vazia" };
  const { id, errors } = pick(res.data);
  if (errors.length) return { ok: false, certain: true, error: errors.map((x) => x.message).join("; ") };
  return id ? { ok: true, id } : { ok: false, certain: false, error: "a Shopify não devolveu o identificador" };
}

function deps(gql: StoreGql): CompDeps {
  const col = () => mongoose.connection.db!.collection("cs_cases");
  const shop = (c: CompCase) => SHOP_BY_STORE[c.store];
  return {
    async loadCase(id) {
      if (!mongoose.isValidObjectId(id)) return null;
      await connectToDatabase();
      const d = (await col().findOne({ _id: oid(id) })) as Json | null;
      if (!d || !SHOP_BY_STORE[String(d.store)]) return null;
      const k = d.compensation as Json | null | undefined;
      const date = (v: unknown) => (v instanceof Date ? v : null);
      return {
        id,
        store: String(d.store),
        orderNumber: String(d.orderNumber ?? ""),
        customerEmail: String(d.customerEmail ?? ""),
        customerName: String(d.customerName ?? ""),
        deletedAt: date(d.deletedAt),
        openedAt: date(d.openedAt),
        compensation: k
          ? {
              // "reembolso" (nome que as rotinas também escrevem) executa-se como reembolso_parcial.
              kind: (normalizeCompensationKind(String(k.kind)) ?? k.kind) as never,
              percent: Number(k.percent),
              amount: Number(k.amount),
              baseAmount: typeof k.baseAmount === "number" ? k.baseAmount : null,
              negotiatedAt: date(k.negotiatedAt),
              status: String(k.status),
              confirmedAt: date(k.confirmedAt),
              confirmedBy: k.confirmedBy ? String(k.confirmedBy) : null,
              attempts: Number(k.attempts ?? 0),
              startedAt: date(k.startedAt),
              sealOk: storedCompensationSealed(id, k),
            }
          : null,
      };
    },
    async readOrder(c) {
      const num = /^#?(\d{3,})$/.exec(c.orderNumber.trim())?.[1];
      if (!num) return null;
      const res = (await gql(shop(c), ORDER, { q: `name:#${num}` })) as { data?: { orders?: { nodes: OrderNode[] } } };
      const node = res.data?.orders?.nodes.find((x) => x.name === `#${num}`);
      return node ? toOrder(node) : null;
    },
    async readCredits(c, o, since) {
      const res = (await gql(
        shop(c),
        `query($id: ID!) { customer(id: $id) { storeCreditAccounts(first: 5) { nodes { transactions(first: 20, reverse: true) { nodes { __typename createdAt amount { amount } ... on StoreCreditAccountCreditTransaction { id } } } } } } }`,
        { id: o.customerId },
      )) as { data?: { customer?: { storeCreditAccounts?: { nodes: Array<{ transactions: { nodes: Array<{ __typename: string; id?: string; createdAt: string; amount: { amount: string } }> } }> } } }; errors?: Array<{ message: string }> };
      if (res.errors?.length) throw new Error(`Não foi possível ler os créditos de loja: ${res.errors[0].message}`);
      return (res.data?.customer?.storeCreditAccounts?.nodes ?? [])
        .flatMap((a) => a.transactions.nodes)
        .filter((t) => t.__typename === "StoreCreditAccountCreditTransaction" && new Date(t.createdAt) >= since)
        .map((t) => ({ id: t.id ?? "crédito", amount: Number(t.amount.amount) }));
    },
    async reserve(c, now) {
      await assertNotPaused("compensacoes");
      const k = c.compensation!;
      const r = await col().updateOne(
        { _id: oid(c.id), "compensation.status": "confirmada", "compensation.amount": k.amount, "compensation.kind": { $in: compensationKindAliases(k.kind) } },
        { $set: { "compensation.status": "em_execucao", "compensation.startedAt": now }, $inc: { "compensation.attempts": 1 } },
      );
      return r.modifiedCount === 1;
    },
    refund: (c, o, parts, note) =>
      mutate(
        () =>
          gql(
            shop(c),
            `mutation($input: RefundInput!, $key: String!) { refundCreate(input: $input) @idempotent(key: $key) { refund { id } userErrors { message } } }`,
            {
              key: `cs-${c.id}-${c.compensation!.confirmedAt!.getTime()}`,
              input: {
                orderId: o.id,
                note,
                notify: true,
                transactions: parts.map((p) => ({ orderId: o.id, parentId: p.parentId, gateway: p.gateway, kind: "REFUND", amount: p.amount.toFixed(2) })),
              },
            },
          ),
        (d) => {
          const x = d.refundCreate as { refund?: { id: string }; userErrors: Array<{ message: string }> } | null;
          return { id: x?.refund?.id, errors: x?.userErrors ?? [] };
        },
      ),
    credit: (c, o) =>
      mutate(
        () =>
          gql(
            shop(c),
            `mutation($id: ID!, $input: StoreCreditAccountCreditInput!) { storeCreditAccountCredit(id: $id, creditInput: $input) { storeCreditAccountTransaction { id } userErrors { message } } }`,
            { id: o.customerId, input: { creditAmount: { amount: c.compensation!.amount.toFixed(2), currencyCode: o.currency }, notify: true } },
          ),
        (d) => {
          const x = d.storeCreditAccountCredit as { storeCreditAccountTransaction?: { id: string }; userErrors: Array<{ message: string }> } | null;
          return { id: x?.storeCreditAccountTransaction?.id, errors: x?.userErrors ?? [] };
        },
      ),
    cancel: (c, o, note) =>
      mutate(
        () =>
          gql(
            shop(c),
            `mutation($orderId: ID!, $note: String) { orderCancel(orderId: $orderId, refundMethod: { originalPaymentMethodsRefund: true }, restock: true, reason: OTHER, notifyCustomer: true, staffNote: $note) { job { id } orderCancelUserErrors { message } } }`,
            { orderId: o.id, note },
          ),
        (d) => {
          const x = d.orderCancel as { job?: { id: string }; orderCancelUserErrors: Array<{ message: string }> } | null;
          return { id: x?.job?.id, errors: x?.orderCancelUserErrors ?? [] };
        },
      ),
    async finish(c, status, info, now) {
      await col().updateOne({ _id: oid(c.id) }, [
        {
          $set: {
            updatedAt: now,
            "compensation.status": status,
            "compensation.error": { $literal: info.error ?? "" },
            ...(status === "executada"
              ? { "compensation.executedAt": now, "compensation.transactionId": { $literal: info.transactionId ?? "" } }
              : { "compensation.lastAttemptAt": now }),
            timeline: {
              $concatArrays: [
                { $ifNull: ["$timeline", []] },
                [{ at: now, n: { $add: [{ $size: { $ifNull: ["$timeline", []] } }, 1] }, summary: { $literal: info.summary } }],
              ],
            },
          },
        },
      ]);
    },
  };
}

/**
 * Devolução pedida pelo botão da app, já confirmada. O que não ficou feito fica «falhada», com o motivo no caso, em vez
 * de esperar por uma rotina: ele vê porquê e decide. Uma devolução a meio nunca muda aqui: lê-se primeiro o Shopify.
 */
export async function payCaseCompensation(gql: StoreGql, caseId: string): Promise<CompOutcome> {
  let r: CompOutcome;
  let threw = false;
  try {
    r = await runCompensation(deps(gql), { caseId, confirm: true });
  } catch (e) {
    threw = true;
    r = { done: false, message: "", why: `algo falhou antes de a fazer (${e instanceof Error ? e.message : "sem resposta"}).` };
  }
  if (r.done) return r;
  const why = r.why ?? "não foi possível fazer a devolução.";
  const stopped = await mongoose.connection.db!.collection("cs_cases").updateOne(
    { _id: oid(caseId), "compensation.status": "confirmada" },
    { $set: { "compensation.status": "falhada", "compensation.error": why, "compensation.lastAttemptAt": new Date() } },
  );
  // O erro veio depois de o pedido sair: o caso continua reservado e o Shopify lê-se antes de tudo.
  if (threw && !stopped.modifiedCount) return { ...r, why: "Não se sabe se ficou feita. Nada se repete: daqui a 10 minutos carregue em «Ver se ficou feita»." };
  return { ...r, why };
}

/** Só lê o Shopify e regista como acabou uma tentativa interrompida; nunca paga. */
export const reconcileCaseCompensation = (gql: StoreGql, caseId: string) => runCompensation(deps(gql), { caseId, confirm: true, onlySettle: true });

export const executeCaseCompensation = (gql: StoreGql, caseId: string, confirm: boolean) =>
  runCompensation(deps(gql), { caseId, confirm });
