import "server-only";
import { alertText, matchAlert, searchRange, type AlertMatch, type AlertOrder, type ChargebackAlert } from "@/lib/chargeback-alert-core";
import { decrypt } from "@/lib/crypto";
import { connectToDatabase } from "@/lib/db";
import { SHOP_BY_STORE, type StoreGql } from "@/lib/mail/case-send";
import { loadStores, storeGql } from "@/lib/store-gql";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";

/** Título do acesso onde o Emanuel guarda a chave que o Chargeback.io mostra ao criar o endereço. */
export const CHARGEBACK_ACCESS_TITLE = "Chargeback.io avisos";
/** A conta do Chargeback.io só tem a RivaSylt, e o alerta não diz a loja. */
const SHOP = SHOP_BY_STORE["rivasylt-it"]!;
const MAX_PAGES = 5;
/** Sem resposta do Shopify neste tempo, o aviso sai sem a encomenda: o prazo do alerta é curto. */
const SEARCH_TIMEOUT_MS = 20_000;

type Money = { shopMoney: { amount: string } };
type OrderNode = {
  id: string;
  name: string;
  currencyCode: string;
  totalRefundedSet: Money;
  disputes: { status: string }[];
  transactions: {
    id: string;
    kind: string;
    status: string;
    paymentId: string | null;
    authorizationCode: string | null;
    amountSet: Money;
    paymentDetails: { number?: string | null } | null;
  }[];
};
type Page = { data?: { orders?: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: OrderNode[] } }; errors?: { message: string }[] };

const ORDERS = `query($q: String!, $after: String) { orders(first: 50, after: $after, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes { id name currencyCode totalRefundedSet { shopMoney { amount } } disputes { status }
    transactions(first: 30) { id kind status paymentId authorizationCode amountSet { shopMoney { amount } } paymentDetails { ... on CardPaymentDetails { number } } } }
} }`;

const toOrder = (o: OrderNode): AlertOrder => ({
  id: o.id,
  name: o.name,
  currency: o.currencyCode,
  refunded: Number(o.totalRefundedSet.shopMoney.amount),
  openDispute: o.disputes.some((d) => /NEEDS_RESPONSE|UNDER_REVIEW/i.test(d.status)),
  charges: o.transactions
    .filter((t) => (t.kind === "SALE" || t.kind === "CAPTURE") && t.status === "SUCCESS")
    .map((t) => ({
      ids: [t.id, t.paymentId, t.authorizationCode].filter((x): x is string => Boolean(x)),
      amount: Number(t.amountSet.shopMoney.amount),
      cardEnd: (t.paymentDetails?.number ?? "").replace(/\D/g, "").slice(-4),
    })),
});

async function ordersAround(gql: StoreGql, boughtAt: Date): Promise<AlertOrder[]> {
  const { from, to } = searchRange(boughtAt);
  const q = `created_at:>='${from.toISOString()}' created_at:<='${to.toISOString()}'`;
  const out: AlertOrder[] = [];
  let after: string | null = null;
  for (let page = 0; page < MAX_PAGES; page++) {
    const res = (await gql(SHOP, ORDERS, { q, after })) as Page;
    const orders = res.data?.orders;
    if (res.errors?.length || !orders) throw new Error(res.errors?.[0]?.message ?? "Resposta vazia do Shopify.");
    out.push(...orders.nodes.map(toOrder));
    if (!orders.pageInfo.hasNextPage) return out;
    after = orders.pageInfo.endCursor;
  }
  throw new Error("Encomendas a mais nesses dias para as ver todas.");
}

async function findOrder(a: ChargebackAlert): Promise<AlertMatch | null | "falhou"> {
  if (!a.boughtAt) return "falhou";
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const search = ordersAround(storeGql(await loadStores()), a.boughtAt);
    const limit = new Promise<never>((_, no) => (timer = setTimeout(() => no(new Error("O Shopify demorou demasiado.")), SEARCH_TIMEOUT_MS)));
    return matchAlert(a, await Promise.race([search, limit]));
  } catch (e) {
    console.error("[chargeback.io] procurar a encomenda:", e instanceof Error ? e.message : e);
    return "falhou";
  } finally {
    clearTimeout(timer);
  }
}

/** A chave da assinatura, no cofre de acessos do espaço de trabalho da ponte. "" = ainda não está lá. */
export async function chargebackSecret(): Promise<string> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!bridge) return "";
  const row = await WorkspaceAccessCredential.findOne({ workspaceId: bridge.workspaceId, title: CHARGEBACK_ACCESS_TITLE, deletedAt: null })
    .sort({ updatedAt: -1 })
    .select("passwordEncrypted")
    .lean();
  try {
    return row ? decrypt(row.passwordEncrypted).trim() : "";
  } catch {
    return "";
  }
}

/** Põe o aviso na fila do grupo da equipa, uma vez por alerta. Se a encomenda não se encontrar, avisa na mesma. */
export async function queueChargebackAlert(a: ChargebackAlert, now = new Date()): Promise<{ queued: boolean; orderSearchFailed: boolean }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId teamChatJid").lean();
  if (!bridge?.teamChatJid) throw new Error("O grupo da equipa ainda não está ligado em Operação > WhatsApp.");
  const workspaceId = bridge.workspaceId;
  const ref = `estorno|${a.id}`.slice(0, 100);
  if (await WhatsAppOutbox.exists({ workspaceId, kind: "estorno", ref })) return { queued: false, orderSearchFailed: false };

  const match = await findOrder(a);
  const r = await requestOutbox({
    workspaceId,
    destino: "equipa",
    text: alertText(a, match, now),
    requestedBy: "chargeback.io",
    reason: "Alerta de estorno novo no Chargeback.io",
    kind: "estorno",
    ref,
  });
  if (!r.ok) throw new Error(r.error);
  return { queued: true, orderSearchFailed: match === "falhou" };
}
