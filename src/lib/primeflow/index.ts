import "server-only";
import { connectToDatabase } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";
import { fail, ok, type McpResult } from "@/lib/mail/imap-tools";
import { SHOP_BY_STORE, type StoreGql } from "@/lib/mail/case-send";
import {
  ORDER_STATUS,
  PRODUCT_STATUS,
  PrimeFlowError,
  balanceReport,
  conversationReport,
  fetchParts,
  ordersReport,
  partLine,
  productsReport,
  request,
  threadsReport,
  type PfCall,
} from "@/lib/primeflow/core";

/** Ferramentas primeflow_* do conector MCP. A chave vem do cofre de acessos e nunca sai nas respostas. */

type Json = Record<string, unknown>;
const BASE = "https://primeflowapp.com/api/v2/client/";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

async function apiKey(): Promise<string> {
  await connectToDatabase();
  const row = await WorkspaceAccessCredential.findOne({ title: /prime\s*flow.*api|api.*prime\s*flow/i, deletedAt: null })
    .sort({ updatedAt: -1 })
    .lean();
  let key = "";
  try {
    key = row?.passwordEncrypted ? decrypt(row.passwordEncrypted).trim() : "";
  } catch {
    key = "";
  }
  if (!key) {
    throw new PrimeFlowError(
      "Falta a chave da PrimeFlow: o Emanuel tem de a criar em PrimeFlow, Definições, API key, e guardá-la no cofre de acessos da app com o título «PrimeFlow API», no campo da palavra-passe.",
    );
  }
  return key;
}

function liveCall(key: string): PfCall {
  return async (path, body) => {
    const res = await fetch(BASE + path, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json", "X-PRIME-FLOW-ACCESS-TOKEN": key },
      body: JSON.stringify(body),
      cache: "no-store",
      signal: AbortSignal.timeout(25_000),
    });
    const text = await res.text();
    try {
      return { status: res.status, body: JSON.parse(text) as Json };
    } catch {
      return { status: res.status === 200 ? 502 : res.status, body: null };
    }
  };
}

async function shopifyId(gql: StoreGql, store: string, number: string): Promise<number> {
  const shop = SHOP_BY_STORE[store];
  if (!shop) throw new PrimeFlowError(`Loja desconhecida: ${store}. Usar ${Object.keys(SHOP_BY_STORE).join(", ")}.`);
  const digits = /^#?(\d{3,})/.exec(number)?.[1];
  if (!digits) throw new PrimeFlowError("Indique o número da encomenda, por exemplo #1433.");
  const res = (await gql(shop, `query($q: String!) { orders(first: 5, query: $q) { nodes { name legacyResourceId } } }`, { q: `name:#${digits}` })) as {
    data?: { orders?: { nodes: Array<{ name: string; legacyResourceId: string }> } };
  };
  const node = res.data?.orders?.nodes.find((o) => o.name === `#${digits}`);
  if (!node) throw new PrimeFlowError(`A encomenda #${digits} não existe no Shopify da loja ${store}.`);
  return Number(node.legacyResourceId);
}

const DATE = { type: "string", description: "AAAA-MM-DD" };
export const PRIMEFLOW_TOOLS = [
  {
    name: "primeflow_order",
    description:
      "PrimeFlow: todas as partes de uma encomenda da Shopify (#1433-A, -B...), com estado, se está paga por nós, preço, rastreio e última milha, último evento, nota do fornecedor e morada. Só leitura.",
    inputSchema: {
      type: "object",
      properties: { store: { type: "string", enum: Object.keys(SHOP_BY_STORE) }, order: { type: "string", description: "Número da Shopify, ex. #1433" } },
      required: ["store", "order"],
    },
  },
  {
    name: "primeflow_orders",
    description:
      "PrimeFlow: lista de encomendas com totais por estado e o valor por pagar por nós. Filtros opcionais: status (erro_morada, nao_cotado, processando, em_transito...), " +
      "unpaid_only, min_date, max_date (data da encomenda), updated_before (sem novidades da transportadora desde essa data). Só leitura.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: Object.keys(ORDER_STATUS) },
        unpaid_only: { type: "boolean" },
        min_date: DATE,
        max_date: DATE,
        updated_before: DATE,
        limit: { type: "number" },
      },
    },
  },
  { name: "primeflow_balance", description: "PrimeFlow: saldo da conta. Só leitura.", inputSchema: { type: "object", properties: {} } },
  {
    name: "primeflow_products",
    description:
      "PrimeFlow: produtos por estado da cotação (bidding = com ofertas por decidir, new-price = preço novo, new-message, out-of-stock, quotation-not-done, open-quotations, accepted), com a menor oferta e as encomendas por processar. Só leitura.",
    inputSchema: {
      type: "object",
      properties: { status: { type: "string", enum: [...PRODUCT_STATUS] }, search: { type: "string" }, page: { type: "number" } },
    },
  },
  {
    name: "primeflow_conversation",
    description: "PrimeFlow: conversa da cotação de um produto (tabelas de medidas, avisos do fornecedor). 'product_id' vem de primeflow_products. Só leitura.",
    inputSchema: { type: "object", properties: { product_id: { type: "number" } }, required: ["product_id"] },
  },
  {
    name: "primeflow_disputes",
    description: "PrimeFlow: disputas (open, action-required, declined, approved) com a última resposta do fornecedor. Só leitura.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["open", "action-required", "declined", "approved"] }, page: { type: "number" } } },
  },
  {
    name: "primeflow_special_requests",
    description: "PrimeFlow: solicitações especiais abertas ou fechadas, com a última mensagem. Só leitura.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["open", "closed"] }, page: { type: "number" } } },
  },
];

export async function callPrimeFlowTool(name: string, args: Json, gql: StoreGql): Promise<McpResult> {
  try {
    const call = liveCall(await apiKey());
    const page = Math.max(1, Math.floor(Number(args.page) || 1));
    switch (name) {
      case "primeflow_order": {
        const id = await shopifyId(gql, str(args.store), str(args.order));
        const { parts } = await fetchParts(call, { shopify_order_id: id }, wait);
        return ok(parts.length ? parts.map((p) => partLine(p, true)).join("\n") : `A encomenda ${str(args.order)} não está na PrimeFlow.`);
      }
      case "primeflow_orders": {
        const filter: Json = {};
        const status = str(args.status);
        if (status) {
          if (!(status in ORDER_STATUS)) return fail(`Estado inválido: ${status}.`);
          filter.order_status = ORDER_STATUS[status];
        }
        if (args.unpaid_only === true) filter.order_payment_status = false;
        if (str(args.min_date)) filter.min_date = str(args.min_date);
        if (str(args.max_date)) filter.max_date = str(args.max_date);
        if (str(args.updated_before)) filter.max_last_logistics_update_date = str(args.updated_before);
        const r = await fetchParts(call, filter, wait);
        const limit = Math.min(500, Math.max(1, Math.floor(Number(args.limit) || 120)));
        return ok(ordersReport(r.parts, r.total, r.complete, limit));
      }
      case "primeflow_balance":
        return ok(balanceReport(await request(call, "get-client-balance", {}, wait)));
      case "primeflow_products": {
        const body: Json = { page };
        if (str(args.status)) body.product_status = str(args.status);
        if (str(args.search)) body.product_search_keys = str(args.search);
        return ok(productsReport(await request(call, "get-products", body, wait)));
      }
      case "primeflow_conversation": {
        const id = Math.floor(Number(args.product_id));
        if (!id) return fail("Indique 'product_id'.");
        return ok(conversationReport(await request(call, "get-quotation-conversations", { product_id: id }, wait)));
      }
      case "primeflow_disputes":
        return ok(threadsReport(await request(call, "get-disputes", { dispute_type: str(args.type) || "open", page }, wait), "disputes"));
      case "primeflow_special_requests":
        return ok(threadsReport(await request(call, "get-special-requests", { request_type: str(args.type) || "open", page }, wait), "special_requests"));
      default:
        return fail(`Ferramenta desconhecida: ${name}`);
    }
  } catch (e) {
    return fail(e instanceof PrimeFlowError ? e.message : `Não foi possível ler a PrimeFlow (${e instanceof Error ? e.message : "erro"}).`);
  }
}
