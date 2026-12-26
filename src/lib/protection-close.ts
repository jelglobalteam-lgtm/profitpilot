import "server-only";
import { recordRun } from "@/lib/automation-log";
import { loadPause } from "@/lib/automation-pause";
import { connectToDatabase } from "@/lib/db";
import { closeInStore, type CloseGql } from "@/lib/protection-close-core";
import { SHOPIFY_API_VERSION, getClientCredentialsToken, normalizeShopDomain } from "@/lib/shopify";
import { getStoreCredentials } from "@/lib/shopify-sync";
import { Store } from "@/models/Store";

const DAYS = 90;
/** O que não couber fica para a noite seguinte. */
const MAX_MS = 60_000;
const REQUEST_MS = 15_000;

async function connect(store: { shopDomain?: string | null }): Promise<CloseGql> {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await getClientCredentialsToken(domain, clientId, clientSecret);
  return async <T>(query: string, variables?: Record<string, unknown>) => {
    const res = await fetch(`https://${domain}/admin/api/${SHOPIFY_API_VERSION}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": accessToken },
      body: JSON.stringify({ query, variables }),
      cache: "no-store",
      signal: AbortSignal.timeout(REQUEST_MS),
    });
    const json = (await res.json()) as { data?: T; errors?: { message: string }[] };
    if (json.errors?.length || !json.data) throw new Error(json.errors?.[0]?.message ?? `Shopify respondeu ${res.status}.`);
    return json.data;
  };
}

/** Todas as noites, depois da sincronização das vendas. Nunca lança. */
export async function closeShippingProtection(): Promise<{ closed: number; failed: number }> {
  const at = new Date();
  const mayWrite = async () => Date.now() - at.getTime() < MAX_MS && !(await loadPause("shopify_escrita")).paused;
  let closed = 0;
  const errors: string[] = [];
  try {
    await connectToDatabase();
    const stores = await Store.find({ deletedAt: null, status: "active", autoSync: true, platform: "shopify" }).lean();
    for (const s of stores) {
      if (!(await mayWrite())) break;
      try {
        const r = await closeInStore(await connect(s), new Date(at.getTime() - DAYS * 86_400_000), mayWrite);
        closed += r.closed;
        errors.push(...r.errors);
      } catch (e) {
        // Loja que não responde: a sincronização das vendas já o regista.
        console.error("[proteção de envio]", s.name, e instanceof Error ? e.message : e);
      }
    }
  } catch (e) {
    errors.push(e instanceof Error ? e.message : "erro");
  }
  if (closed || errors.length) {
    await recordRun("shopify_escrita", { runId: `protecao:${at.toISOString()}`, at, ok: closed, failed: errors.length, note: closed ? `Proteção de envio fechada: ${closed}.` : "", error: errors.join(" ") });
  }
  return { closed, failed: errors.length };
}
