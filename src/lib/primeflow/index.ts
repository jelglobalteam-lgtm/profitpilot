import "server-only";
import { disputeCostBlocker, scanMiaCost, specialRequestCostBlocker } from "@/lib/cost-guard-core";
import { connectToDatabase } from "@/lib/db";
import { assertNotPaused } from "@/lib/automation-pause";
import { decrypt } from "@/lib/crypto";
import type { QuoteImages } from "@/lib/mia-proof-core";
import { plainText } from "@/lib/cs-case-search";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { PrimeflowImageView } from "@/models/PrimeflowImageView";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";
import { readEmailPhotos } from "@/lib/mail/case-photos";
import { goodsParts } from "@/lib/shipping-protection";
import { MailError, fail, ok, type McpResult } from "@/lib/mail/imap-tools";
import { photoToJpeg } from "@/lib/mail/photos";
import { SHOP_BY_STORE, type StoreGql } from "@/lib/mail/case-send";
import {
  ADDRESS_FIELDS,
  ORDER_STATUS,
  PRODUCT_STATUS,
  acceptedQuote,
  addressErrorParts,
  bypassOrderIds,
  addressMismatches,
  SPECIAL_CATEGORY,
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
  specialRequestsReport,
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
import { MAX_DISPUTE_PHOTOS, cropPhoto, joinPhotos, parseCrop } from "@/lib/primeflow/dispute-photo";
import {
  DISPUTE_ISSUE,
  DISPUTE_SOLUTION,
  DISPUTE_TYPES,
  HISTORY_FROM,
  disputesReport,
  fetchThreads,
  mergeDisputes,
  openDisputeBlocker,
  openSpecials,
  pastDisputes,
  planDispute,
  REPLACES_SPECIAL,
  siblingDisputes,
  waitingDisputes,
  type DisputeInput,
  type WaitingDispute,
} from "@/lib/primeflow/disputes";
import { LABEL_WAIT, labelReport, type PastAsk } from "@/lib/primeflow/label-wait";
import { conversationImages, imagesContent, readLimited, type ImageLoader } from "@/lib/primeflow/conversation-images";

/**
 * Ferramentas primeflow_* do conector MCP. A chave vem do cofre de acessos e nunca sai nas respostas.
 * Escrevem, e só com confirm=true: primeflow_update_address, primeflow_address_ok, primeflow_special_request_create,
 * primeflow_dispute_create, primeflow_quote_request. Aceitar cotações fixa o preço que pagamos e faz-se só no site da PrimeFlow, por uma pessoa.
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
  if (!digits) throw new PrimeFlowError("Indique o número da encomenda, por exemplo #1001.");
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
const ORDER_ARGS = { store: { type: "string", enum: Object.keys(SHOP_BY_STORE) }, order: { type: "string", description: "Número da Shopify, ex. #1001" } };
/**
 * Todas as partes com data de encomenda desde minDate (só leitura), para a conferência das taxas da Mia.
 * Páginas de 50; para no fim ou em maxPages. complete=false se ficou a meio.
 */
export async function partsSince(minDate: string, maxPages = 30, onFallback?: () => void): Promise<{ parts: Part[]; complete: boolean }> {
  const call = await readCall(onFallback);
  const parts: Part[] = [];
  for (let page = 1; page <= maxPages; page++) {
    const d = await request(call, "get-orders-for-client", { min_date: minDate, page }, wait);
    const rows = Array.isArray(d.orders_data) ? (d.orders_data as Json[]) : [];
    parts.push(...rows.map(toPart));
    if (!rows.length || page >= (Number(d.pageCount) || 1)) return { parts, complete: true };
  }
  return { parts, complete: false };
}

/** Saldo da conta, em euros (só leitura). Sem um número certo dá erro: nunca se toma por zero. */
export async function clientBalance(): Promise<number> {
  const d = await request(await readCall(), "get-client-balance", {}, wait);
  const value = d.balance === null || d.balance === undefined || d.balance === "" ? NaN : Number(d.balance);
  if (!Number.isFinite(value)) throw new PrimeFlowError("a PrimeFlow não devolveu o saldo.");
  return value;
}

/** Partes de uma encomenda, pelo número da Shopify (só leitura). */
export async function orderParts(store: string, order: string, gql: StoreGql): Promise<{ parts: Part[]; complete: boolean }> {
  const id = await shopifyId(gql, store, order);
  return fetchParts(await readCall(), { shopify_order_id: id }, wait);
}

/** O mesmo, quando já se sabe o número interno da encomenda na Shopify (só leitura). */
export async function partsOfShopifyOrder(id: number): Promise<{ parts: Part[]; complete: boolean }> {
  return fetchParts(await readCall(), { shopify_order_id: id }, wait);
}

/** A cotação aceite de um produto e as imagens que a conversa dela tem agora, sem as descarregar (só leitura). */
export async function quoteImages(productId: number): Promise<QuoteImages> {
  const call = await readCall();
  const [history, talk] = [
    await request(call, "get-quotation-history", { product_ids: [productId], is_required_bid: 1 }, wait),
    await request(call, "get-quotation-conversations", { product_id: productId, is_image_required: 1 }, wait),
  ];
  return { productId, ...acceptedQuote(history, productId), images: conversationImages(talk).map((i) => i.key) };
}

/** Estados em que uma peça sem rastreio ainda pode estar por enviar. */
const OPEN_STATUS = ["processando", "nao_cotado", "em_espera", "erro_morada", "aguarda_rastreio", "reenvio"];

/**
 * As encomendas de uma loja com peças ainda sem rastreio, com todas as peças de cada uma (só leitura). Primeiro veem-se as que
 * estão por enviar; depois lê-se tudo desde a mais antiga, para apanhar também as outras peças. Uma leitura a meio dá erro.
 */
export async function openOrderParts(shop: string): Promise<Part[]> {
  const name = shop.replace(/\.myshopify\.com$/, "");
  const call = await readCall();
  const cut = () => new PrimeFlowError("a PrimeFlow não devolveu a lista completa. Tentar outra vez.");
  const open: Part[] = [];
  for (const s of OPEN_STATUS) {
    const r = await fetchParts(call, { order_status: ORDER_STATUS[s] }, wait);
    if (!r.complete) throw cut();
    open.push(...goodsParts(r.parts).filter((p) => p.store === name && !p.tracking && !p.localTracking));
  }
  if (!open.length) return [];
  const days = open.map((p) => p.created.slice(0, 10));
  if (days.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d))) throw new PrimeFlowError("a PrimeFlow devolveu uma peça sem data.");
  // Um dia de folga, pelo fuso da PrimeFlow.
  const from = new Date(Date.parse(days.sort()[0]) - 86_400_000).toISOString().slice(0, 10);
  const all = await partsSince(from, 60);
  if (!all.complete) throw cut();
  const number = (p: Part) => p.number.split("-")[0];
  const wanted = new Set(open.map(number));
  const byId = new Map([...open, ...all.parts.filter((p) => p.store === name && wanted.has(number(p)))].map((p) => [p.id, p]));
  return [...byId.values()];
}

/** Disputas à espera de resposta nossa, desde sempre (só leitura), para o controlo de falhas. */
export async function disputesWaitingForUs(): Promise<WaitingDispute[]> {
  const call = await readCall();
  const lists = [];
  for (const type of ["open", "action-required", "declined"]) lists.push(await fetchThreads(call, "disputes", type, wait));
  return waitingDisputes(mergeDisputes(lists));
}

/** Fotografias pedidas, dos emails da caixa, pela ordem dada. Uma que falte trava tudo: depois já não se junta nenhuma. */
async function disputePhotos(mailbox: string, wanted: Json[]): Promise<Buffer[]> {
  if (!wanted.length) return [];
  if (!mailbox) throw new PrimeFlowError("Indique 'mailbox', a caixa onde estão os emails das fotografias.");
  const { resolveMailbox } = await import("@/lib/mailbox");
  const cred = await resolveMailbox(mailbox);
  const out: Buffer[] = [];
  const emails = new Map<string, Awaited<ReturnType<typeof readEmailPhotos>>>();
  for (const w of wanted) {
    const uid = Math.floor(Number(w.uid));
    if (!(uid > 0)) throw new PrimeFlowError("Cada fotografia precisa do 'uid' do email.");
    const folder = str(w.folder) || "INBOX";
    const key = `${folder}|${uid}`;
    const all = emails.get(key) ?? (await readEmailPhotos(cred, folder, uid, 2400));
    emails.set(key, all);
    const index = str(w.index) ? Number(w.index) : null;
    const crop = w.crop === undefined || w.crop === null ? null : parseCrop(w.crop);
    if (w.crop && !crop) throw new PrimeFlowError("'crop' são quatro percentagens: esquerda, topo, direita e fundo da zona a manter, ex. [0, 10, 100, 80].");
    if (crop && index === null) throw new PrimeFlowError("Para cortar uma fotografia com 'crop', indique qual é com 'index'.");
    const chosen = index === null ? all : all.filter((p) => p.index === index);
    if (!chosen.length) {
      throw new PrimeFlowError(`Email ${uid} em ${folder}: ${index === null ? "não tem fotografias" : `o anexo ${index} não é uma fotografia (há ${all.map((p) => p.index).join(", ") || "nenhuma"})`}.`);
    }
    for (const p of chosen) {
      if (!p.dataUrl) throw new PrimeFlowError(`Email ${uid}: não foi possível abrir a fotografia ${p.index}.`);
      const photo = Buffer.from(p.dataUrl.slice(p.dataUrl.indexOf(",") + 1), "base64");
      out.push(crop ? await cropPhoto(photo, crop) : photo);
    }
  }
  if (out.length > MAX_DISPUTE_PHOTOS) throw new PrimeFlowError(`São ${out.length} fotografias e cabem ${MAX_DISPUTE_PHOTOS}: escolha as melhores com 'index'.`);
  return out;
}

type DisputeRun =
  /** uncertain: o pedido chegou a sair, por isso a disputa pode ter ficado aberta. */
  | { error: string; uncertain?: boolean }
  | { error: null; what: string; message: string; parts: Part[]; notes: string[]; past: string; photos: number; image: Buffer | null; opened: boolean; seen: boolean };

/**
 * Prepara a disputa com todos os travões e, só com confirm, abre-a. Serve o conector e o ecrã de comparar fotografias.
 * replaceSpecials: junta a frase que diz que substitui a solicitação especial aberta, em vez de recusar.
 */
async function runDispute(
  call: PfCall,
  writer: () => Promise<PfCall>,
  orderId: number,
  input: DisputeInput,
  opts: { confirm: boolean; replaceSpecials?: boolean; blocker: () => string | null; loadPhotos: () => Promise<Buffer[]> },
): Promise<DisputeRun> {
  const { parts } = await fetchParts(call, { shopify_order_id: orderId }, wait);
  let plan = planDispute(parts, input);
  if (!plan.body) return { error: plan.error };
  const blocked = opts.blocker();
  if (blocked) return { error: blocked };

  const openDisputes = async () => mergeDisputes([await fetchThreads(call, "disputes", "open", wait), await fetchThreads(call, "disputes", "action-required", wait)]);
  const open = await openDisputes();
  const already = openDisputeBlocker(plan.chosen, open);
  if (already) return { error: already };
  const specials = await fetchThreads(call, "special_requests", "open", wait);
  let special = openSpecials(plan.chosen, specials, input.message);
  if (special.error && opts.replaceSpecials) {
    const message = `${input.message.trim()}\n${REPLACES_SPECIAL}`;
    plan = planDispute(parts, { ...input, message });
    if (!plan.body) return { error: plan.error };
    special = openSpecials(plan.chosen, specials, message);
  }
  if (special.error) return { error: special.error };

  const photos = await opts.loadPhotos();
  const image = photos.length ? await joinPhotos(photos) : null;
  const notes = [special.note, siblingDisputes(plan.chosen, open)].filter(Boolean);
  const message = str(plan.body.dispute_conversion);
  const what =
    `Disputa «${input.issue}», solução «${input.solution}», para ${plan.chosen.map((p) => `${p.number} (${p.status}, ${p.item})`).join("; ")}:\n${message}` +
    `${plan.body.others_reason ? `\nMotivo escrito: ${str(plan.body.others_reason)}` : ""}\n${photos.length ? `Fotografias: ${photos.length}, numa só imagem.` : "Sem fotografias."}${notes.map((n) => `\n${n}`).join("")}`;
  const done = { error: null, what, message, parts: plan.chosen, notes, photos: photos.length, image };

  if (!opts.confirm) {
    const past = pastDisputes(plan.chosen, [...(await fetchThreads(call, "disputes", "declined", wait)), ...(await fetchThreads(call, "disputes", "approved", wait))]);
    return { ...done, past, opened: false, seen: false };
  }

  if (image) plan.body.attachment = { name: `${plan.chosen[0].number.replace(/[^\w-]/g, "")}.jpg`, data: image.toString("base64") };
  const write = await writer();
  try {
    await send(write, "create-dispute", plan.body, wait);
  } catch (e) {
    return { error: `A disputa pode não ter ficado aberta: ${e instanceof Error ? e.message : "erro"}`, uncertain: true };
  }
  // A disputa já foi: uma falha a conferir não pode parecer uma falha a abrir.
  const seen = await openDisputes().then((rows) => Boolean(openDisputeBlocker(plan.chosen, rows)), () => false);
  return { ...done, past: "", opened: true, seen };
}

async function createDispute(call: PfCall, writer: () => Promise<PfCall>, gql: StoreGql, args: Json): Promise<McpResult> {
  const id = await shopifyId(gql, str(args.store), str(args.order));
  const wanted = Array.isArray(args.photos) ? (args.photos as Json[]) : [];
  const input: DisputeInput = {
    parts: Array.isArray(args.parts) ? args.parts.map(str) : [],
    issue: str(args.issue),
    solution: str(args.solution),
    message: str(args.message),
    otherReason: str(args.other_reason),
    photos: wanted.length,
  };
  const texts = [input.message, input.otherReason].filter(Boolean).join("\n");
  const r = await runDispute(call, writer, id, input, {
    confirm: args.confirm === true,
    blocker: () => disputeCostBlocker({ message: texts, order: str(args.order), quote: str(args.quote), saidAt: str(args.said_at), messageId: str(args.message_id) }, new Date()),
    loadPhotos: () => disputePhotos(str(args.mailbox), wanted),
  });
  if (r.error !== null) return fail(r.uncertain ? `${r.error}\nAntes de repetir, veja em primeflow_disputes se já lá está.` : r.error);
  if (!r.opened) {
    const preview = ok(`PRÉ-VISUALIZAÇÃO (nada aberto). ${r.what}${r.past ? `\nATENÇÃO, já houve disputa: ${r.past}.` : ""}\nVeja a imagem e repita com confirm=true.`);
    return r.image ? { ...preview, content: [...preview.content, { type: "image", data: r.image.toString("base64"), mimeType: "image/jpeg" }] } : preview;
  }
  return ok(`Aberta na PrimeFlow. ${r.what}\n${r.seen ? "Conferido: já aparece nas disputas abertas." : "Ainda não aparece nas disputas abertas: confirmar em primeflow_disputes e não voltar a abrir."}`);
}

const liveWriter = async () => {
  await assertNotPaused("primeflow_escrita");
  return liveCall(await apiKey(true));
};

/** As partes de uma encomenda e porque é que cada uma não se pode disputar ("" se pode). Só leitura, para o ecrã de comparar fotografias. */
export async function disputableParts(orderIds: number[]): Promise<{ part: Part; blocked: string }[]> {
  const call = await readCall();
  const [open, action, ...orders] = await Promise.all([
    fetchThreads(call, "disputes", "open", wait),
    fetchThreads(call, "disputes", "action-required", wait),
    ...orderIds.map((id) => fetchParts(call, { shopify_order_id: id }, wait).then((r) => r.parts)),
  ]);
  const disputes = mergeDisputes([open, action]);
  return goodsParts(orders.flat()).map((part) => ({
    part,
    blocked: openDisputeBlocker([part], disputes) ? "Já tem uma disputa aberta" : !part.paid ? "Ainda não a pagámos à Mia" : /cancel|refund/i.test(part.status) ? "Já cancelada ou reembolsada" : "",
  }));
}

/** Disputa por artigo errado, pedida no ecrã de comparar fotografias. Quem chama confirma antes que é o Emanuel. */
export async function wrongItemDispute(
  orderId: number,
  input: { parts: string[]; solution: "reembolso" | "reenviar"; message: string; photos: number },
  opts: { confirm: boolean; loadPhotos: () => Promise<Buffer[]> },
): Promise<DisputeRun> {
  const accepts = scanMiaCost(input.message).accepts;
  return runDispute(await readCall(), liveWriter, orderId, { ...input, issue: "produto_errado", otherReason: "" }, {
    ...opts,
    replaceSpecials: true,
    blocker: () => (accepts.length ? `O texto aceita um custo («${accepts[0].slice(0, 160)}»): numa disputa nunca se aceitam custos.` : null),
  });
}

export const PRIMEFLOW_TOOLS = [
  {
    name: "primeflow_order",
    description:
      "PrimeFlow: todas as partes de uma encomenda da Shopify (#1001-A, -B...), com estado, se está paga por nós, preço, rastreio e última milha, último evento, nota do fornecedor e morada. Só leitura.",
    inputSchema: {
      type: "object",
      properties: { store: { type: "string", enum: Object.keys(SHOP_BY_STORE) }, order: { type: "string", description: "Número da Shopify, ex. #1001" } },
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
  {
    name: "primeflow_label_wait",
    description:
      "PrimeFlow: todos os pacotes de todas as lojas que só têm etiqueta, com o que fazer hoje a cada um: perguntar à Mia (já com os textos a gravar), repor um pedido cujo prazo acabou, ou esperar e até quando. " +
      "Cada produto compara-se com o tempo que costuma demorar, medido nos últimos envios. É esta lista que decide quando se pergunta por um pacote só com etiqueta: não contar dias à mão. Conta com os pedidos já gravados e com «VOLTA A dd/mm/aaaa». Só leitura: não grava nem envia nada.",
    inputSchema: { type: "object", properties: {} },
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
      "'supplier' limita as imagens a um fornecedor (ex. o da cotação aceite). requote=true lê a conversa da nova ronda de um bestseller. " +
      "Antes de pedir uma tabela de medidas à Mia é preciso abrir aqui TODAS as imagens, sem 'supplier': fica registado e é a prova que whatsapp_mia_check_save confere.",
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
    description:
      "PrimeFlow: disputas (open, action-required, declined, approved, ou all) com a última mensagem e o aviso «ESPERA RESPOSTA NOSSA» quando o fornecedor escreveu por último ou recusou sem resposta nossa. " +
      "Por defeito as abertas, desde sempre; min_date limita. Só leitura: responder ou cancelar faz-se no site.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: [...DISPUTE_TYPES, "all"] }, min_date: DATE } },
  },
  {
    name: "primeflow_dispute_create",
    description:
      "PrimeFlow: ABRE uma disputa ao fornecedor, para pedir um reembolso ou um novo envio (algo correu mal com a encomenda). Comprovativos, rastreio local e alterações antes do envio não são disputa. " +
      "Só com as palavras do Emanuel a pedi-la: 'quote', 'said_at' (ISO com fuso) e 'message_id' (cmsg_...). Um texto que aceita um custo é recusado, e também se a parte já tiver uma disputa aberta. Com uma solicitação especial aberta (não se consegue cancelar), a mensagem tem de dizer que a disputa a substitui. " +
      "Artigo errado, danificado, medidas erradas e má qualidade precisam de fotografias, tiradas dos emails do cliente (mail_search dá a pasta e o uid) e juntas numa só imagem, até 6. " +
      "Devolvido ao remetente e artigos em falta: issue=outro com other_reason. Depois de aberta, responder, juntar fotografias ou cancelar só no site. Sem confirm=true só mostra o pedido e a imagem.",
    inputSchema: {
      type: "object",
      properties: {
        ...ORDER_ARGS,
        parts: { type: "array", items: { type: "string" }, description: "Partes, ex. 1002-A-1; 1002-A apanha todas as linhas dessa letra" },
        issue: { type: "string", enum: Object.keys(DISPUTE_ISSUE) },
        solution: { type: "string", enum: Object.keys(DISPUTE_SOLUTION) },
        message: { type: "string", description: "Mensagem ao fornecedor, em inglês, tal como vai" },
        other_reason: { type: "string", description: "Só com issue=outro, em inglês, ex. Returned to sender" },
        mailbox: { type: "string", description: "Caixa dos emails das fotografias, ex. info@rivasylt.it" },
        photos: {
          type: "array",
          description: "Emails com as fotografias, pela ordem em que devem aparecer. Sem 'index' vão todas as desse email.",
          items: {
            type: "object",
            properties: { uid: { type: "number" }, folder: { type: "string", description: "Caminho da pasta (por defeito INBOX)" }, index: { type: "number", description: "Número do anexo em mail_read" }, crop: { type: "array", items: { type: "number" }, description: "Zona a manter, em % [esquerda, topo, direita, fundo], para tirar caras, moradas e etiquetas" } },
            required: ["uid"],
          },
        },
        quote: { type: "string" },
        said_at: { type: "string" },
        message_id: { type: "string" },
        confirm: { type: "boolean" },
      },
      required: ["store", "order", "parts", "issue", "solution", "message", "quote", "said_at", "message_id"],
    },
  },
  {
    name: "primeflow_update_address",
    description:
      "PrimeFlow: GRAVA a morada de envio de uma encomenda (o mesmo que Ver mais, lápis em Informações do cliente, Save). " +
      "Ou from_shopify=true (copia a morada atual do Shopify, o caminho normal depois de a corrigir lá), ou só os campos que mudam (os outros ficam como estão; '-' limpa um campo opcional). " +
      "Muda todas as partes ainda não enviadas, ou só 'part' (ex. 1003-A; partes com o mesmo id de encomenda na PrimeFlow mudam juntas); telefone vai só com dígitos; partes com rastreio, em trânsito, entregues ou canceladas ficam como estão. " +
      "Sem confirm=true só mostra antes e depois. Depois de gravar, volta a ler e diz se a PrimeFlow ficou com a morada pedida.",
    inputSchema: {
      type: "object",
      properties: {
        ...ORDER_ARGS,
        part: { type: "string", description: "Opcional: só esta parte, ex. 1003-A" },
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
      "para todas as partes ou só 'part'. A descrição vai tal como escrita para o fornecedor (em inglês). Um texto que aceita um custo é recusado. Um que peça um reenvio, uma troca ou outra coisa que nos possa ser cobrada, e a categoria mudar_tamanho_variante, só seguem com as palavras do Emanuel a pedi-lo: 'quote', 'said_at' (ISO com fuso) e 'message_id' (cmsg_...). Responder ou fechar um pedido não existe na API. Sem confirm=true só mostra o pedido.",
    inputSchema: {
      type: "object",
      properties: {
        ...ORDER_ARGS,
        part: { type: "string", description: "Opcional: só esta parte, ex. 1003-A" },
        category: { type: "string", enum: Object.keys(SPECIAL_CATEGORY) },
        description: { type: "string" },
        quote: { type: "string" },
        said_at: { type: "string" },
        message_id: { type: "string" },
        confirm: { type: "boolean" },
      },
      required: ["store", "order", "category", "description"],
    },
  },
  {
    name: "primeflow_quote_history",
    description:
      "PrimeFlow: cotações de até 50 produtos, com a aceite, cada fornecedor (id da cotação, nível, taxas, disputas) e o preço por unidade por país. Só leitura: aceitar faz-se no site da PrimeFlow.",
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
    name: "primeflow_special_requests",
    description: "PrimeFlow: solicitações especiais abertas (por defeito) ou fechadas, desde sempre, com a resposta do fornecedor; min_date limita. Só leitura.",
    inputSchema: { type: "object", properties: { type: { type: "string", enum: ["open", "closed"] }, min_date: DATE } },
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

/** Nome da loja como vai à Mia. A RivaSylt tem duas com a mesma Shopify: conta o país da morada. null = loja que já não se segue. */
function storeLabelOf(p: Part): string | null {
  const own = (Object.keys(SHOP_BY_STORE) as CsStoreKey[]).filter((k) => SHOP_BY_STORE[k] === `${p.store}.myshopify.com`);
  if (!own.length) return null;
  const german = /(?:^|, )(?:DE|AT|Germany|Austria)$/i.test(p.address);
  return CS_STORE_LABEL[own.length > 1 && own.includes("rivasylt-de") ? (german ? "rivasylt-de" : "rivasylt-it") : own[0]];
}

/** Pacotes só com etiqueta: o que perguntar hoje à Mia (label-wait.ts). Lê a PrimeFlow e os pedidos já gravados. */
async function labelWait(now: Date, onFallback: () => void): Promise<string> {
  const since = new Date(now.getTime() - LABEL_WAIT.historyDays * 86_400_000);
  const read = await partsSince(since.toISOString().slice(0, 10), 60, onFallback);
  await connectToDatabase();
  const docs = await CsMiaMessage.find({ deletedAt: null, textEn: { $nin: ["", null] }, updatedAt: { $gt: since } })
    .select("status textEn followUp reply asked.result asked.reason updatedAt")
    .lean<{ _id: unknown; status?: string; textEn?: string; followUp?: string; reply?: string; asked?: { result?: string; reason?: string } | null; updatedAt: Date }[]>();
  const asks: PastAsk[] = docs.map((d) => ({
    id: String(d._id),
    status: d.status ?? "",
    textEn: plainText(d.textEn),
    followUp: plainText(d.followUp),
    // O motivo de uma revisão antiga fica gravado depois de o pedido voltar à lista: só conta se foi com ele que saiu.
    notes: [d.asked?.result === "retirado" ? str(d.asked.reason) : "", plainText(d.reply)],
    updatedAt: d.updatedAt,
  }));
  return labelReport(read, asks, storeLabelOf, now);
}

export async function callPrimeFlowTool(name: string, args: Json, gql: StoreGql): Promise<McpResult> {
  let fellBack = false;
  const result = await runPrimeFlowTool(name, args, gql, () => (fellBack = true));
  return fellBack ? { ...result, content: [...result.content, { type: "text", text: FALLBACK_NOTE }] } : result;
}

async function runPrimeFlowTool(name: string, args: Json, gql: StoreGql, onFallback: () => void): Promise<McpResult> {
  try {
    const call = await readCall(onFallback);
    const writer = liveWriter;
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
        const blocked = specialRequestCostBlocker(
          { category: str(args.category), description: str(args.description), quote: str(args.quote), saidAt: str(args.said_at), messageId: str(args.message_id) },
          new Date(),
        );
        if (blocked) return fail(blocked);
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
      // Fechada: fica só a recusa, para quem ainda tenha a ferramenta na lista perceber o que fazer.
      case "primeflow_quote_accept":
        return fail("O conector já não aceita cotações: aceitar fixa o preço que pagamos. Quem as aceita é a Laura, no site da PrimeFlow. Nada foi aceite.");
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
      case "primeflow_label_wait":
        return ok(await labelWait(new Date(), onFallback));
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
        const all = conversationImages(d, str(args.supplier));
        const shown: string[] = [];
        const images = await imagesContent(all, Number(args.image_from) || 1, loadImage(maxPx), shown);
        // Só a conversa da cotação aceite, sem filtro, prova que não há imagens nenhumas.
        const none = !all.length && !str(args.supplier);
        if (args.requote !== true && (shown.length || none)) {
          await PrimeflowImageView.create({ productId: id, at: new Date(), shown }).catch((e: unknown) => console.error("[imagens da PrimeFlow]", e instanceof Error ? e.message : e));
        }
        return { content: [...text.content, ...images], isError: false };
      }
      case "primeflow_disputes": {
        const type = str(args.type) || "open";
        const lists = [];
        for (const t of type === "all" ? DISPUTE_TYPES : [type]) lists.push(await fetchThreads(call, "disputes", t, wait, str(args.min_date) || HISTORY_FROM));
        return ok(disputesReport(mergeDisputes(lists)));
      }
      case "primeflow_dispute_create":
        return await createDispute(call, writer, gql, args);
      case "primeflow_special_requests":
        return ok(specialRequestsReport(await fetchThreads(call, "special_requests", str(args.type) || "open", wait, str(args.min_date) || HISTORY_FROM)));
      default:
        return fail(`Ferramenta desconhecida: ${name}`);
    }
  } catch (e) {
    return fail(e instanceof PrimeFlowError || e instanceof MailError ? e.message : `Não foi possível falar com a PrimeFlow (${e instanceof Error ? e.message : "erro"}).`);
  }
}
