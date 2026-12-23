import "server-only";
import { connectToDatabase } from "@/lib/db";
import { assertNotPaused } from "@/lib/automation-pause";
import { decrypt } from "@/lib/crypto";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";
import { fail, ok, type McpResult } from "@/lib/mail/imap-tools";
import { photoToJpeg } from "@/lib/mail/photos";
import { SHOP_BY_STORE, type StoreGql } from "@/lib/mail/case-send";
import {
  ADDRESS_FIELDS,
  ORDER_STATUS,
  PRODUCT_STATUS,
  addressErrorParts,
  bypassOrderIds,
  addressMismatches,
  SPECIAL_CATEGORY,
  acceptPreview,
  addressPlanReport,
  bypassReport,
  perProductReport,
  planSpecialRequest,
  quoteHistoryReport,
  planAddress,
  send,
  type PfAddress,
  PrimeFlowError,
  balanceReport,
  topupsReport,
  conversationReport,
  fetchParts,
  ordersReport,
  partLine,
  productsReport,
  request,
  threadsReport,
  withReadFallback,
  type PfCall,
  type Part,
  toPart,
} from "@/lib/primeflow/core";
import {
  advertisedCollections,
  collectionQuotesReport,
  pfIndex,
  pickQuotes,
  sessionRows,
  todayIn,
  type CollectionPlan,
} from "@/lib/primeflow/collection-quotes";
import { conversationImages, imagesContent, readLimited, type ImageLoader } from "@/lib/primeflow/conversation-images";

/**
 * Ferramentas primeflow_* do conector MCP. A chave vem do cofre de acessos e nunca sai nas respostas.
 * Escrevem, e só com confirm=true: primeflow_update_address, primeflow_address_ok, primeflow_special_request_create,
 * primeflow_quote_request e primeflow_quote_accept (esta mexe em dinheiro: fixa o preço que pagamos).
 */

type Json = Record<string, unknown>;
const BASE = "https://primeflowapp.com/api/v2/client/";
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
const str = (v: unknown) => (typeof v === "string" ? v.trim() : typeof v === "number" ? String(v) : "");

/**
 * Há duas chaves no cofre: «PrimeFlow API» (leitura) e «PrimeFlow escrita» (edição). As leituras usam a
 * primeira; só as escritas usam a de edição. Exceção: readCall, quando a de leitura é recusada.
 */
async function apiKey(write = false): Promise<string> {
  await connectToDatabase();
  const title = write ? /prime\s*flow.*(escrita|edi[cç][aã]o|edit|write)/i : /prime\s*flow.*api|api.*prime\s*flow/i;
  const row = await WorkspaceAccessCredential.findOne({ title, deletedAt: null })
    .sort({ updatedAt: -1 })
    .lean();
  let key = "";
  try {
    key = row?.passwordEncrypted ? decrypt(row.passwordEncrypted).trim() : "";
  } catch {
    key = "";
  }
  if (!key && write) {
    throw new PrimeFlowError("Falta a chave de edição da PrimeFlow no cofre de acessos da app (título «PrimeFlow escrita», no campo da palavra-passe).");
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

const FALLBACK_NOTE = "[Contingência: a PrimeFlow recusou a chave de leitura («PrimeFlow API») e isto foi lido com a de edição. Falta trocar a de leitura no cofre de acessos da app.]";

/** Chamada para leituras, com a chave de edição como contingência (withReadFallback). */
async function readCall(onFallback: () => void = () => {}): Promise<PfCall> {
  const live = async (write: boolean) => {
    try {
      return liveCall(await apiKey(write));
    } catch (e) {
      if (e instanceof PrimeFlowError) return null;
      throw e;
    }
  };
  const warn = () => {
    console.warn("PrimeFlow: chave de leitura recusada, leitura feita com a de edição.");
    onFallback();
  };
  return withReadFallback(await live(false), () => live(true), warn);
}

/** Descarrega uma imagem da conversa (sem a chave: a ligação já vem assinada) e reduz para JPEG. */
const loadImage =
  (maxPx: number): ImageLoader =>
  async (url) => {
    const res = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(25_000) });
    if (!res.ok) {
      await res.body?.cancel();
      throw new Error(`resposta ${res.status}`);
    }
    const out = await photoToJpeg(await readLimited(res), { type: res.headers.get("content-type") ?? "", filename: new URL(url).pathname, maxPx, quality: 80 });
    if (!out) throw new Error("não é uma imagem que se consiga abrir");
    return { data: out.data.toString("base64"), mimeType: out.mimeType };
  };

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

/** Morada de envio atual da encomenda no Shopify, já com os nomes de campo da PrimeFlow. */
async function shopifyAddress(gql: StoreGql, store: string, id: number): Promise<Partial<PfAddress>> {
  const res = (await gql(
    SHOP_BY_STORE[store],
    `query($id: ID!) { order(id: $id) { email shippingAddress { firstName lastName company address1 address2 city province provinceCode zip country phone } } }`,
    { id: `gid://shopify/Order/${id}` },
  )) as { data?: { order?: { email?: string | null; shippingAddress?: Record<string, string | null> | null } } };
  const a = res.data?.order?.shippingAddress;
  if (!a) throw new PrimeFlowError("O Shopify não devolveu a morada de envio desta encomenda: indicar os campos à mão.");
  const v = (k: string) => str(a[k] ?? "");
  return {
    first_name: v("firstName"),
    last_name: v("lastName") || "-",
    company: v("company") || "-",
    address1: v("address1"),
    address2: v("address2") || "-",
    city: v("city"),
    province: v("province") || "-",
    province_code: v("provinceCode") || "-",
    zip: v("zip"),
    country_name: v("country"),
    phone: v("phone") || "-",
    email: str(res.data?.order?.email ?? ""),
  };
}

const DATE = { type: "string", description: "AAAA-MM-DD" };
const ORDER_ARGS = { store: { type: "string", enum: Object.keys(SHOP_BY_STORE) }, order: { type: "string", description: "Número da Shopify, ex. #1433" } };
/**
 * Todas as partes com data de encomenda desde minDate (só leitura), para a conferência das taxas da Mia.
 * Páginas de 50; para no fim ou em maxPages. complete=false se ficou a meio.
 */
export async function partsSince(minDate: string, maxPages = 30): Promise<{ parts: Part[]; complete: boolean }> {
  const call = await readCall();
  const parts: Part[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const d = await request(call, "get-orders-for-client", { min_date: minDate, page }, wait);
    const rows = Array.isArray(d.orders_data) ? (d.orders_data as Json[]) : [];
    parts.push(...rows.map(toPart));
    if (!rows.length || page >= (Number(d.pageCount) || 1)) return { parts, complete: true };
  }
  return { parts, complete: false };
}

/** Partes de uma encomenda, pelo número da Shopify (só leitura). */
export async function orderParts(store: string, order: string, gql: StoreGql): Promise<{ parts: Part[]; complete: boolean }> {
  const id = await shopifyId(gql, store, order);
  return fetchParts(await readCall(), { shopify_order_id: id }, wait);
}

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
    name: "primeflow_topups",
    description:
      "PrimeFlow: carregamentos do saldo (o que enviámos e o que a PrimeFlow aprovou), de todos os estados (approved, pending, failed, declined), com data, valor creditado em euros, meio de pagamento, referência e nota. Serve para conferir com as transferências do extrato do banco. Só leitura.",
    inputSchema: {
      type: "object",
      properties: {
        status: { type: "string", enum: ["approved", "pending", "failed", "declined"] },
        from_date: DATE,
        to_date: DATE,
      },
    },
  },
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
    description:
      "PrimeFlow: conversa da cotação de um produto (avisos do fornecedor, tabelas de medidas). 'product_id' vem de primeflow_products. Só leitura. " +
      "As tabelas de medidas costumam vir em imagem: images=true devolve também as imagens (até 8 por chamada; image_from para continuar). " +
      "'supplier' limita as imagens a um fornecedor (ex. o da cotação aceite). requote=true lê a conversa da nova ronda de um bestseller.",
    inputSchema: {
      type: "object",
      properties: {
        product_id: { type: "number" },
        images: { type: "boolean" },
        supplier: { type: "string", description: "Parte do nome do fornecedor, ex. winwin" },
        image_from: { type: "number", description: "Número da primeira imagem a devolver (por defeito 1)" },
        max_px: { type: "number", description: "Lado maior de cada imagem, 400 a 2400 (por defeito 1400)" },
        requote: { type: "boolean" },
      },
      required: ["product_id"],
    },
  },
  {
    name: "primeflow_disputes",
    description: "PrimeFlow: disputas (open, action-required, declined, approved) com a última resposta do fornecedor. Só leitura.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["open", "action-required", "declined", "approved"] }, page: { type: "number" } } },
  },
  {
    name: "primeflow_update_address",
    description:
      "PrimeFlow: GRAVA a morada de envio de uma encomenda (o mesmo que Ver mais, lápis em Informações do cliente, Save). " +
      "Ou from_shopify=true (copia a morada atual do Shopify, o caminho normal depois de a corrigir lá), ou só os campos que mudam (os outros ficam como estão; '-' limpa um campo opcional). " +
      "Muda todas as partes ainda não enviadas, ou só 'part' (ex. 1663-A; partes com o mesmo id de encomenda na PrimeFlow mudam juntas); telefone vai só com dígitos; partes com rastreio, em trânsito, entregues ou canceladas ficam como estão. " +
      "Sem confirm=true só mostra antes e depois. Depois de gravar, volta a ler e diz se a PrimeFlow ficou com a morada pedida.",
    inputSchema: {
      type: "object",
      properties: {
        ...ORDER_ARGS,
        part: { type: "string", description: "Opcional: só esta parte, ex. 1663-A" },
        from_shopify: { type: "boolean" },
        ...Object.fromEntries(ADDRESS_FIELDS.map((k) => [k, { type: "string" }])),
        confirm: { type: "boolean" },
      },
      required: ["store", "order"],
    },
  },
  {
    name: "primeflow_address_ok",
    description:
      "PrimeFlow: marca como confirmada a morada atual das partes em «Address error» de uma encomenda (o «Sim» depois do Save), sem mudar a morada. " +
      "Usar só quando a morada está certa (ex. o cliente confirmou, ou 'snc' em Itália). Sem confirm=true só mostra as partes.",
    inputSchema: { type: "object", properties: { ...ORDER_ARGS, confirm: { type: "boolean" } }, required: ["store", "order"] },
  },
  {
    name: "primeflow_special_request_create",
    description:
      "PrimeFlow: ABRE um pedido especial ao fornecedor sobre uma encomenda (prova de envio, prova de entrega, as duas, rastreio local, mudar tamanho/variante, outro), " +
      "para todas as partes ou só 'part'. A descrição vai tal como escrita para o fornecedor (em inglês). Responder ou fechar um pedido não existe na API. Sem confirm=true só mostra o pedido.",
    inputSchema: {
      type: "object",
      properties: {
        ...ORDER_ARGS,
        part: { type: "string", description: "Opcional: só esta parte, ex. 1663-A" },
        category: { type: "string", enum: Object.keys(SPECIAL_CATEGORY) },
        description: { type: "string" },
        confirm: { type: "boolean" },
      },
      required: ["store", "order", "category", "description"],
    },
  },
  {
    name: "primeflow_quote_history",
    description:
      "PrimeFlow: cotações de até 50 produtos, com a aceite, cada fornecedor (id da cotação, nível, taxas, disputas) e o preço por unidade por país. Só leitura. Dá o quotation_id para primeflow_quote_accept.",
    inputSchema: { type: "object", properties: { product_ids: { type: "array", items: { type: "number" } } }, required: ["product_ids"] },
  },
  {
    name: "primeflow_quote_request",
    description: "PrimeFlow: PEDE cotação de até 20 produtos (o mesmo que «Solicitação de cotação»; o produto passa a Bidding). Não aceita nada nem mexe em dinheiro. Sem confirm=true só mostra os produtos.",
    inputSchema: { type: "object", properties: { product_ids: { type: "array", items: { type: "number" } }, confirm: { type: "boolean" } }, required: ["product_ids"] },
  },
  {
    name: "primeflow_collection_quotes",
    description:
      "PrimeFlow + Shopify: coleções que estão a ser anunciadas (visitas de entrada de ontem e anteontem acima do mínimo) e, para cada uma, os primeiros produtos pela ordem da coleção com o estado na PrimeFlow. " +
      "Devolve a escolha do dia: um produto «Not quoted» de cada coleção (mais visitas primeiro) e o que sobrar do limite na coleção com mais visitas. Só leitura: o pedido faz-se depois com primeflow_quote_request. " +
      "Por defeito: lojas ativas (rivasylt-it, marlow-and-co, monique-amsterdam), limit 5, min_sessions 100, first 24.",
    inputSchema: {
      type: "object",
      properties: {
        stores: { type: "array", items: { type: "string" } },
        limit: { type: "number" },
        min_sessions: { type: "number" },
        first: { type: "number" },
      },
    },
  },
  {
    name: "primeflow_quote_accept",
    description:
      "PrimeFlow: ACEITA a cotação de um fornecedor para um produto. MEXE EM DINHEIRO: fixa o preço que passamos a pagar por cada encomenda desse produto. " +
      "Um produto de cada vez; a cotação tem de existir em primeflow_quote_history. Sem confirm=true mostra a nova contra a atual. Recusar ofertas não existe na API.",
    inputSchema: { type: "object", properties: { product_id: { type: "number" }, quotation_id: { type: "number" }, confirm: { type: "boolean" } }, required: ["product_id", "quotation_id"] },
  },
  {
    name: "primeflow_special_requests",
    description: "PrimeFlow: solicitações especiais abertas ou fechadas, com a última mensagem. Só leitura.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["open", "closed"] }, page: { type: "number" } } },
  },
];

const ACTIVE_STORES = ["rivasylt-it", "marlow-and-co", "monique-amsterdam"];

/** Junta visitas por coleção (ShopifyQL), produtos da coleção (Shopify) e estado na PrimeFlow, e escolhe os pedidos do dia. */
async function collectionQuotes(call: PfCall, gql: StoreGql, args: Json): Promise<string> {
  const limit = Math.min(20, Math.max(1, Math.floor(Number(args.limit) || 5)));
  const minSessions = Math.max(1, Math.floor(Number(args.min_sessions) || 100));
  const first = Math.min(50, Math.max(1, Math.floor(Number(args.first) || 24)));
  const keys = Array.isArray(args.stores) && args.stores.length ? args.stores.map((v) => str(v)) : ACTIVE_STORES;
  const unknown = keys.filter((k) => !SHOP_BY_STORE[k]);
  if (unknown.length) throw new PrimeFlowError(`Loja desconhecida: ${unknown.join(", ")}. Usar ${Object.keys(SHOP_BY_STORE).join(", ")}.`);
  const shops = [...new Set(keys.map((k) => SHOP_BY_STORE[k]))];
  const plans: CollectionPlan[] = [];
  const notes: string[] = [];
  for (const shop of shops) {
    const storeName = shop.replace(/\.myshopify\.com$/, "");
    const visits = (await gql(
      shop,
      `query { shop { ianaTimezone } shopifyqlQuery(query: "FROM sessions SHOW sessions WHERE landing_page_type = 'Collection' GROUP BY landing_page_path, day SINCE -4d UNTIL today ORDER BY sessions DESC LIMIT 200") { tableData { rows } parseErrors } }`,
      {},
    )) as { data?: { shop?: { ianaTimezone?: string }; shopifyqlQuery?: { tableData?: { rows?: unknown }; parseErrors?: unknown } } };
    const q = visits.data?.shopifyqlQuery;
    if (!q?.tableData) {
      notes.push(`${storeName}: o Shopify não devolveu as visitas (${JSON.stringify(q?.parseErrors ?? visits).slice(0, 200)}).`);
      continue;
    }
    const advertised = advertisedCollections(sessionRows(q.tableData.rows), todayIn(visits.data?.shop?.ianaTimezone || "Europe/Rome"), minSessions);
    if (!advertised.length) continue;
    const pfRows: Json[] = [];
    for (let p = 1; p <= 10; p++) {
      const d = await request(call, "get-products", { product_search_keys: storeName, page: p }, wait);
      pfRows.push(...(Array.isArray(d.products_data) ? (d.products_data as Json[]) : []));
      if (!(Number(d.pageCount) > p)) break;
      if (p === 10) notes.push(`${storeName}: a PrimeFlow tem mais de 10 páginas de produtos; só as primeiras foram lidas.`);
    }
    const pf = pfIndex(pfRows, storeName);
    for (const c of advertised) {
      const res = (await gql(
        shop,
        `query($h: String!) { collectionByHandle(handle: $h) { title products(first: 100, sortKey: COLLECTION_DEFAULT) { nodes { legacyResourceId title status } } } }`,
        { h: c.handle },
      )) as { data?: { collectionByHandle?: { title: string; products: { nodes: Array<{ legacyResourceId: string; title: string; status: string }> } } | null } };
      const col = res.data?.collectionByHandle;
      if (!col) {
        notes.push(`${storeName}: a coleção ${c.handle} tem visitas mas não existe no Shopify (página apagada ou com outro nome).`);
        continue;
      }
      const items = col.products.nodes
        .filter((n) => n.status === "ACTIVE")
        .slice(0, first)
        .map((n) => {
          const hit = pf.get(String(n.legacyResourceId));
          return { shopifyId: String(n.legacyResourceId), title: n.title, pfId: hit?.id ?? null, pfStatus: hit?.status ?? "" };
        });
      plans.push({ store: storeName, handle: c.handle, title: col.title, sessions: c.sessions, items });
    }
  }
  return collectionQuotesReport(plans, pickQuotes(plans, limit), notes, { limit, minSessions, first });
}

export async function callPrimeFlowTool(name: string, args: Json, gql: StoreGql): Promise<McpResult> {
  let fellBack = false;
  const result = await runPrimeFlowTool(name, args, gql, () => (fellBack = true));
  return fellBack ? { ...result, content: [...result.content, { type: "text", text: FALLBACK_NOTE }] } : result;
}

async function runPrimeFlowTool(name: string, args: Json, gql: StoreGql, onFallback: () => void): Promise<McpResult> {
  try {
    const call = await readCall(onFallback);
    const writer = async () => {
      await assertNotPaused();
      return liveCall(await apiKey(true));
    };
    const productIds = (max: number) => {
      const ids = [...new Set((Array.isArray(args.product_ids) ? args.product_ids : []).map((v) => Math.floor(Number(v))).filter((n) => n > 0))];
      if (!ids.length) throw new PrimeFlowError("Indique 'product_ids' (vêm de primeflow_products).");
      if (ids.length > max) throw new PrimeFlowError(`No máximo ${max} produtos de cada vez.`);
      return ids;
    };
    const page = Math.max(1, Math.floor(Number(args.page) || 1));
    switch (name) {
      case "primeflow_order": {
        const id = await shopifyId(gql, str(args.store), str(args.order));
        const { parts } = await fetchParts(call, { shopify_order_id: id }, wait);
        return ok(parts.length ? parts.map((p) => partLine(p, true)).join("\n") : `A encomenda ${str(args.order)} não está na PrimeFlow.`);
      }
      case "primeflow_update_address": {
        const store = str(args.store);
        const id = await shopifyId(gql, store, str(args.order));
        const change: Partial<PfAddress> = args.from_shopify === true ? await shopifyAddress(gql, store, id) : {};
        if (args.from_shopify !== true) for (const k of ADDRESS_FIELDS) if (str(args[k])) change[k] = str(args[k]);
        const { parts } = await fetchParts(call, { shopify_order_id: id }, wait);
        const plan = planAddress(parts, change, str(args.part));
        if (plan.error) return fail(plan.error);
        if (args.confirm !== true || !plan.writes.length) return ok(addressPlanReport(plan, false));
        const done: typeof plan.writes = [];
        for (const w of plan.writes) {
          try {
            await send(await writer(), "update-address", w.body, wait);
            done.push(w);
          } catch (e) {
            const report = addressPlanReport({ ...plan, writes: done }, true);
            return fail(`${done.length ? `${report}\n` : ""}Parou em ${w.parts.map((p) => p.number).join(", ")}: ${e instanceof Error ? e.message : "erro"}`);
          }
        }
        const fresh = await fetchParts(call, { shopify_order_id: id }, wait);
        const off = addressMismatches(plan, fresh.parts);
        const report = addressPlanReport(plan, true);
        return off.length ? fail(`${report}\nConferência depois de gravar:\n${off.join("\n")}`) : ok(`${report}\nConferido: a PrimeFlow mostra a morada nova.`);
      }
      case "primeflow_address_ok": {
        const id = await shopifyId(gql, str(args.store), str(args.order));
        const { parts } = await fetchParts(call, { shopify_order_id: id }, wait);
        const errs = addressErrorParts(parts);
        if (!errs.length) return ok(parts.length ? `Nenhuma parte em erro de morada (${parts.map((p) => `${p.number} ${p.status}`).join(", ")}).` : "A encomenda não está na PrimeFlow.");
        const list = errs.map((p) => `${p.number} · ${p.address}`).join("\n");
        if (args.confirm !== true) return ok(`PRÉ-VISUALIZAÇÃO (nada gravado). Ficam com a morada confirmada:\n${list}\nRepita com confirm=true.`);
        return ok(bypassReport(await send(await writer(), "update-bypass-address-error-order", { order_id: bypassOrderIds(errs) }, wait), parts));
      }
      case "primeflow_special_request_create": {
        const id = await shopifyId(gql, str(args.store), str(args.order));
        const { parts } = await fetchParts(call, { shopify_order_id: id }, wait);
        const plan = planSpecialRequest(parts, str(args.category), str(args.description), str(args.part));
        if (!plan.body) return fail(plan.error);
        const what = `Pedido especial «${str(args.category)}» para ${plan.chosen.map((p) => `${p.number} (${p.status})`).join(", ")}:\n${str(plan.body.description)}`;
        if (args.confirm !== true) return ok(`PRÉ-VISUALIZAÇÃO (nada enviado ao fornecedor). ${what}\nRepita com confirm=true.`);
        const r = await send(await writer(), "create-special-request", plan.body, wait);
        return ok(`Aberto na PrimeFlow. ${what}${typeof r.data === "string" ? `\n(${r.data})` : ""}`);
      }
      case "primeflow_quote_history":
        return ok(quoteHistoryReport(await request(call, "get-quotation-history", { product_ids: productIds(50), is_required_bid: 1 }, wait)));
      case "primeflow_quote_request": {
        const ids = productIds(20);
        if (args.confirm !== true) return ok(`PRÉ-VISUALIZAÇÃO (nada pedido). Pedir cotação dos produtos ${ids.join(", ")}. Repita com confirm=true.`);
        return ok(perProductReport(await send(await writer(), "request-quotation", { product_ids: ids }, wait), "Cotação pedida."));
      }
      case "primeflow_collection_quotes":
        return ok(await collectionQuotes(call, gql, args));
      case "primeflow_quote_accept": {
        const productId = Math.floor(Number(args.product_id));
        const quotationId = Math.floor(Number(args.quotation_id));
        if (!productId || !quotationId) return fail("Indique 'product_id' e 'quotation_id' (vêm de primeflow_quote_history).");
        const preview = acceptPreview(await request(call, "get-quotation-history", { product_ids: [productId], is_required_bid: 1 }, wait), productId, quotationId);
        if (preview.error) return fail(preview.error);
        if (args.confirm !== true) return ok(`PRÉ-VISUALIZAÇÃO (nada aceite).\n${preview.text}\nRepita com confirm=true.`);
        const r = await send(await writer(), "accept-quotation", { quotations: [{ product_id: productId, quotation_id: quotationId }] }, wait);
        return ok(`${perProductReport(r, "Cotação aceite.")}\n${preview.text}`);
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
      case "primeflow_topups": {
        const body: Json = { sorting: "asc" };
        if (str(args.status)) body.status = str(args.status);
        if (str(args.from_date)) body.from_date = str(args.from_date);
        if (str(args.to_date)) body.to_date = str(args.to_date);
        const pages: Json[] = [];
        for (let p = 1; p <= 10; p++) {
          const d = await request(call, "get-topups", { ...body, page: p }, wait);
          pages.push(d);
          const pg = d.pagination && typeof d.pagination === "object" ? (d.pagination as Json) : {};
          if (!(Number(pg.pageCount) > p)) break;
        }
        return ok(topupsReport(pages));
      }
      case "primeflow_products": {
        const body: Json = { page };
        if (str(args.status)) body.product_status = str(args.status);
        if (str(args.search)) body.product_search_keys = str(args.search);
        return ok(productsReport(await request(call, "get-products", body, wait)));
      }
      case "primeflow_conversation": {
        const id = Math.floor(Number(args.product_id));
        if (!id) return fail("Indique 'product_id'.");
        const body: Json = { product_id: id };
        if (args.images === true) body.is_image_required = 1;
        if (args.requote === true) body.is_bestseller_product_conversation = 1;
        const d = await request(call, "get-quotation-conversations", body, wait);
        const text = ok(conversationReport(d));
        if (args.images !== true) return text;
        const maxPx = Math.min(2400, Math.max(400, Math.floor(Number(args.max_px)) || 1400));
        const images = await imagesContent(conversationImages(d, str(args.supplier)), Number(args.image_from) || 1, loadImage(maxPx));
        return { content: [...text.content, ...images], isError: false };
      }
      case "primeflow_disputes":
        return ok(threadsReport(await request(call, "get-disputes", { dispute_type: str(args.type) || "open", page }, wait), "disputes"));
      case "primeflow_special_requests":
        return ok(threadsReport(await request(call, "get-special-requests", { request_type: str(args.type) || "open", page }, wait), "special_requests"));
      default:
        return fail(`Ferramenta desconhecida: ${name}`);
    }
  } catch (e) {
    return fail(e instanceof PrimeFlowError ? e.message : `Não foi possível falar com a PrimeFlow (${e instanceof Error ? e.message : "erro"}).`);
  }
}
