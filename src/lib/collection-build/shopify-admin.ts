import "server-only";

import { getStoreCredentials } from "@/lib/shopify-sync";
import {
  SHOPIFY_API_VERSION,
  getClientCredentialsToken,
  normalizeShopDomain,
} from "@/lib/shopify";

type Json = Record<string, unknown>;

export type AdminGql = <T = Json>(query: string, variables?: Json) => Promise<T>;

type StoreLike = {
  _id: unknown;
  name: string;
  shopDomain?: string | null;
  credentials?: string | null;
  currency?: string | null;
};

const tokenCache = new Map<string, { token: string; expiresAt: number }>();

async function tokenFor(store: StoreLike): Promise<string> {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const hit = tokenCache.get(domain);
  if (hit && hit.expiresAt > Date.now() + 60_000) return hit.token;
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const t = await getClientCredentialsToken(domain, clientId, clientSecret);
  tokenCache.set(domain, {
    token: t.accessToken,
    expiresAt: Date.now() + Math.max(600, t.expiresIn || 3600) * 1000,
  });
  return t.accessToken;
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Cliente Admin GraphQL de uma loja; lança erro com a mensagem da Shopify. */
export function adminGqlFor(store: StoreLike): AdminGql {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  return async <T,>(query: string, variables?: Json): Promise<T> => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const token = await tokenFor(store);
      const res = await fetch(
        `https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            "X-Shopify-Access-Token": token,
          },
          body: JSON.stringify({ query, variables }),
          cache: "no-store",
        },
      );
      if (res.status === 401) tokenCache.delete(domain);
      if (res.status === 429 || res.status >= 500 || res.status === 401) {
        await sleep(1500 * (attempt + 1));
        continue;
      }
      const json = (await res.json().catch(() => ({}))) as {
        data?: T;
        errors?: Array<{ message?: string; extensions?: { code?: string } }>;
      };
      const throttled = json.errors?.some((e) => e.extensions?.code === "THROTTLED");
      if (throttled) {
        await sleep(2000 * (attempt + 1));
        continue;
      }
      if (json.errors?.length) {
        throw new Error(
          `${store.name}: ${json.errors.map((e) => e.message).join("; ")}`,
        );
      }
      if (!json.data) throw new Error(`${store.name}: resposta vazia da Shopify.`);
      return json.data;
    }
    throw new Error(`${store.name}: a Shopify não respondeu (tente de novo).`);
  };
}

export function userErrorsMessage(
  errs: Array<{ message?: string; field?: string[] | null }> | null | undefined,
): string | null {
  if (!errs?.length) return null;
  return errs.map((e) => e.message ?? "erro").join("; ");
}
