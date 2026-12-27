import "server-only";
import { connectToDatabase } from "@/lib/db";
import type { StoreGql } from "@/lib/mail/case-send";
import { SHOPIFY_API_VERSION, getClientCredentialsToken, normalizeShopDomain } from "@/lib/shopify";
import { getStoreCredentials } from "@/lib/shopify-sync";
import { Store } from "@/models/Store";

type Json = Record<string, unknown>;

/** Lojas Shopify ligadas à app, com credenciais. */
export async function loadStores() {
  await connectToDatabase();
  return Store.find({
    platform: "shopify",
    deletedAt: null,
    credentials: { $exists: true, $ne: null },
  }).lean();
}

export async function runOnStore(
  store: Awaited<ReturnType<typeof loadStores>>[number],
  query: string,
  variables?: Json,
) {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await getClientCredentialsToken(
    domain,
    clientId,
    clientSecret,
  );
  const res = await fetch(
    `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Shopify-Access-Token": accessToken,
      },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
    },
  );
  return res.json();
}

/** GraphQL pela morada da loja, para quem só sabe o domínio. */
export const storeGql =
  (stores: Awaited<ReturnType<typeof loadStores>>): StoreGql =>
  async (shopDomain, query, variables) => {
    const store = stores.find((s) => normalizeShopDomain(s.shopDomain ?? "") === shopDomain);
    if (!store) throw new Error(`loja ${shopDomain} não está ligada`);
    return runOnStore(store, query, variables);
  };
