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
/**
 * O pedido da noite morre aos 300 s, já com as vendas lá dentro. Depois da última verificação ainda cabem dois
 * pedidos à Shopify e o registo: sem esta folga, perdia-se a conta do que se fechou.
 */
const STOP_MS = 240_000;
const REQUEST_MS = 15_000;

const inTime = <T>(work: Promise<T>): Promise<T> => {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, no) => {
    timer = setTimeout(() => no(new Error("a Shopify não respondeu a tempo.")), REQUEST_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
};

async function connect(store: { shopDomain?: string | null }): Promise<CloseGql> {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const { clientId, clientSecret } = getStoreCredentials(store as never);
  const { accessToken } = await inTime(getClientCredentialsToken(domain, clientId, clientSecret));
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

/** Todas as noites, depois da sincronização das vendas. `requestAt` é a hora a que o pedido da noite começou. Nunca lança. */
export async function closeShippingProtection(requestAt: Date): Promise<{ closed: number; failed: number }> {
  const at = new Date();
  const until = Math.min(at.getTime() + MAX_MS, requestAt.getTime() + STOP_MS);
  // Sem se saber se alguém carregou em parar, pára-se, e o que já se fechou fica contado.
  const goOn = async () => Date.now() < until && !(await loadPause("shopify_escrita").catch(() => ({ paused: true }))).paused;
  let closed = 0;
  const errors: string[] = [];
  try {
    await connectToDatabase();
    const stores = await Store.find({ deletedAt: null, status: "active", autoSync: true, platform: "shopify" }).lean();
    for (const s of stores) {
      if (!(await goOn())) break;
      try {
        const r = await closeInStore(await connect(s), new Date(at.getTime() - DAYS * 86_400_000), goOn);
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
