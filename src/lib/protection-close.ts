import "server-only";
import { recordRun } from "@/lib/automation-log";
import { assertNotPaused, loadPause } from "@/lib/automation-pause";
import { connectToDatabase } from "@/lib/db";
import { canClose, onlyProtectionLeft, protectionFulfillments, type CloseOrder, type FulfillmentOrderRow } from "@/lib/protection-close-core";
import { SHOPIFY_API_VERSION, getClientCredentialsToken, normalizeShopDomain } from "@/lib/shopify";
import { getStoreCredentials } from "@/lib/shopify-sync";
import { Store } from "@/models/Store";

const DAYS = 90;
const PAGES = 5;

const SCOPES = `{ currentAppInstallation { accessScopes { handle } } }`;
const ORDERS = `query($q: String!, $after: String) { orders(first: 50, after: $after, sortKey: CREATED_AT, reverse: true, query: $q) {
  pageInfo { hasNextPage endCursor }
  nodes {
    id name cancelledAt
    lineItems(first: 50) { pageInfo { hasNextPage } nodes { title unfulfilledQuantity } }
    fulfillments(first: 20) { status fulfillmentLineItems(first: 5) { nodes { lineItem { title } } } }
  }
} }`;
const WAITING = `query($id: ID!) { order(id: $id) { fulfillmentOrders(first: 20) { nodes {
  id status supportedActions { action }
  lineItems(first: 50) { pageInfo { hasNextPage } nodes { id remainingQuantity lineItem { title } } }
} } } }`;
const CLOSE = `mutation($fulfillment: FulfillmentInput!) { fulfillmentCreate(fulfillment: $fulfillment) { fulfillment { status } userErrors { message } } }`;

type Gql = <T>(query: string, variables?: Record<string, unknown>) => Promise<T>;

async function connect(store: { shopDomain?: string | null }): Promise<Gql> {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await getClientCredentialsToken(domain, clientId, clientSecret);
  return async <T>(query: string, variables?: Record<string, unknown>) => {
    const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    });
    const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (json.errors?.length || !json.data) throw new Error(json.errors?.[0]?.message ?? `Shopify respondeu ${res.status}.`);
    return json.data;
  };
}

/** Fecha a proteção nas encomendas de uma loja cujos artigos já saíram. Devolve quantas linhas fechou. */
async function closeInStore(gql: Gql): Promise<number> {
  const { currentAppInstallation: app } = await gql<{ currentAppInstallation: { accessScopes: { handle: string }[] } }>(SCOPES);
  if (!canClose(app.accessScopes.map((s) => s.handle))) return 0;
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const q = `fulfillment_status:partial created_at:>='${since}'`;
  let closed = 0;
  let after: string | null = null;
  for (let page = 0; page < PAGES; page++) {
    const { orders }: { orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: CloseOrder[] } } = await gql(ORDERS, { q, after });
    for (const o of orders.nodes.filter(onlyProtectionLeft)) {
      const { order } = await gql<{ order: { fulfillmentOrders: { nodes: FulfillmentOrderRow[] } } | null }>(WAITING, { id: o.id });
      for (const fulfillment of protectionFulfillments(order?.fulfillmentOrders.nodes ?? [])) {
        await assertNotPaused("shopify_escrita");
        const { fulfillmentCreate: r } = await gql<{ fulfillmentCreate: { fulfillment: { status: string } | null; userErrors: { message: string }[] } }>(CLOSE, { fulfillment });
        if (r.userErrors.length || !r.fulfillment) throw new Error(`${o.name}: ${r.userErrors[0]?.message ?? "a Shopify não confirmou."}`);
        closed++;
      }
    }
    if (!orders.pageInfo.hasNextPage) break;
    after = orders.pageInfo.endCursor;
  }
  return closed;
}

/** Todas as noites, antes de sincronizar as vendas. Nunca lança: uma falha aqui não pode travar a sincronização. */
export async function closeShippingProtection(): Promise<{ closed: number; failed: number }> {
  const at = new Date();
  let closed = 0;
  const errors: string[] = [];
  try {
    await connectToDatabase();
    if ((await loadPause("shopify_escrita")).paused) return { closed: 0, failed: 0 };
    const stores = await Store.find({ deletedAt: null, status: "active", autoSync: true, platform: "shopify" }).lean();
    for (const s of stores) {
      try {
        closed += await closeInStore(await connect(s));
      } catch (e) {
        errors.push(`${s.name}: ${e instanceof Error ? e.message : "erro"}`);
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : "erro");
  }
  if (errors.length) console.error("[proteção de envio]", errors.join(" | "));
  if (closed || errors.length) {
    await recordRun("shopify_escrita", { runId: `protecao:${at.toISOString()}`, at, ok: closed, failed: errors.length, note: closed ? `Proteção de envio fechada em ${closed} encomenda(s).` : "", error: errors[0] });
  }
  return { closed, failed: errors.length };
}
