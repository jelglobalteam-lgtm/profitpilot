import "server-only";
import type { StoreGql } from "@/lib/mail/case-send";
import { ownerWorkspaceId } from "@/lib/owner-workspace";
import { SHOPIFY_API_VERSION, getClientCredentialsToken, normalizeShopDomain } from "@/lib/shopify";
import { getStoreCredentials } from "@/lib/shopify-sync";
import { Store } from "@/models/Store";

type Json = Record<string, unknown>;

/** Lojas Shopify do espaço de trabalho da JEL, e só dele. */
export async function loadStores() {
  const workspaceId = await ownerWorkspaceId();
  return Store.find({
    workspaceId,
    platform: "shopify",
    deletedAt: null,
    credentials: { $exists: true, $ne: null },
  }).lean();
}

export type ConnectedStore = Awaited<ReturnType<typeof loadStores>>[number];

export async function runOnStore(store: ConnectedStore, query: string, variables?: Json) {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await getClientCredentialsToken(domain, clientId, clientSecret);
  const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
    body: JSON.stringify({ query, variables }),
    cache: "no-store",
  });
  return res.json();
}

/** Pedidos à Shopify pelo domínio da loja; as lojas leem-se uma vez, no primeiro pedido. */
export function storeGql(): StoreGql {
  let stores: ReturnType<typeof loadStores> | null = null;
  return async (shopDomain, query, variables) => {
    const store = (await (stores ??= loadStores())).find((s) => normalizeShopDomain(s.shopDomain ?? "") === shopDomain);
    if (!store) throw new Error(`loja ${shopDomain} não está ligada`);
    return runOnStore(store, query, variables);
  };
}
