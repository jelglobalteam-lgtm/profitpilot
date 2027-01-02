import "server-only";

import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { convertToBaseCurrency } from "@/lib/fx";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { waitForImage } from "@/lib/collection-build/assets";
import { acceptedCost } from "@/lib/collection-flow/pieces";
import { atLeast, floorPrice } from "@/lib/collection-flow/publish-core";
import { priceEuFeeEur } from "@/lib/eu-price-fee";
import { BuildPiece, type BuildPieceDoc } from "@/models/BuildPiece";
import { FIXED_RATES, housePrice } from "@/lib/collection-build/pricing";
import { isSizeOptionName, toUkSize } from "@/lib/collection-build/uk-sizes";
import { jelCodeFromTags } from "@/lib/collection-build/jel-codes";
import { buildFinalOrder } from "@/lib/collection-build/ordering";
import { collectionInProductLink, collectionTagRule, parseSourceLink } from "@/lib/collection-build/source-links";
import { fetchSourceProductJson, fetchSourceStore } from "@/lib/collection-build/source-fetch";
import { VALIDATED_RULES, cleanTitle, sourceBrands, unwantedText, validatedCopy } from "@/lib/collection-build/validated-copy";
import {
  addTags,
  allocateJelCodes,
  ensureSmartCollection,
  findByJel,
  jelCol,
  matchBuild,
  publicationIds,
  publishEverywhere,
  refreshSources,
  reorderCollection,
  shopLocale,
  type StoreLean,
  sourceCollectionTitle,
} from "@/lib/collection-build/service";
import {
  COPY_RULES,
  copyError,
  normalizeCopy,
  type CopySource,
  type CopyStore,
  type ProductCopy,
} from "@/lib/collection-build/import-copy";

/**
 * Importação direta, como o Claude faz à mão:
 * 1. lê os links do concorrente e vê o que já existe na loja base;
 * 2. por produto: o Claude do chat escreve os textos de cada loja (ferramentas
 *    collection_import_pending/collection_import_save, sem API paga); a app cria o
 *    produto na loja base (imagens da origem, cada cor ligada à sua imagem,
 *    preços x4,95/x9,95, inventário não controlado, código JEL, todos os
 *    canais) e depois nas outras lojas com as imagens do CDN da base;
 *    produtos que já existem só recebem as etiquetas;
 * 3. no fim: coleção inteligente por etiqueta em cada loja, com a mesma ordem.
 * Corre por passos curtos (cada pedido faz o que couber no tempo).
 */

type Opt = { name: string; values: string[] };

export type ImportItem = {
  sourceKey: string;
  title: string;
  imageUrl: string;
  status: "pending" | "awaiting_copy" | "done" | "error";
  error?: string;
  /** Pedido (corrida) em que falhou: não se tenta outra vez na mesma corrida. */
  runId?: string;
  existing?: boolean;
  baseTagged?: boolean;
  jel?: string;
  baseProductId?: string;
  baseTitle?: string;
  baseHandle?: string;
  baseImage?: string;
  basePrice?: number;
  /** Textos por loja (ID da loja). */
  copies?: Record<string, ProductCopy>;
  /** Texto de partida para o Claude e lojas que ainda precisam de texto. */
  copySource?: CopySource;
  needStores?: string[];
  /** Coleções validadas: nomes da loja de origem, que não podem ficar no texto, e o que falta tratar nele. */
  sourceBrands?: string[];
  copyFix?: string[];
  /** Produto criado ou encontrado em cada loja (ID da loja → ID do produto). */
  stores?: Record<string, string>;
};

export type ImportProgress = {
  more: boolean;
  phase: "checked" | "products" | "finished";
  total: number;
  done: number;
  errors: Array<{ title: string; error: string }>;
  /** Produtos à espera dos textos do Claude do chat. */
  awaiting: number;
  message: string;
};

const STEP_BUDGET_MS = 170_000;
/** Tempo que um produto costuma precisar (Claude + 4 lojas). */
const PER_PRODUCT_MS = 75_000;
const MAX_IMAGES = 20;

const UA =
  "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36";

const OPTION_NAMES: Record<string, { color: string; size: string }> = {
  it: { color: "Colore", size: "Taglia" },
  nl: { color: "Kleur", size: "Maat" },
  en: { color: "Colour", size: "Size" },
  pt: { color: "Cor", size: "Tamanho" },
  de: { color: "Farbe", size: "Größe" },
  fr: { color: "Couleur", size: "Taille" },
};

const CLOSING: Record<string, string> = {
  it: "Spedizione express gratuita e sconti attivi.",
  nl: "Gratis expreszending en actieve kortingen.",
  en: "Free express delivery and active discounts.",
};

function optionKind(name: string): "color" | "size" | null {
  if (/^(colou?r|colore|colori|kleur|farbe|couleur|cor|colores)$/i.test(name.trim())) return "color";
  if (isSizeOptionName(name)) return "size";
  return null;
}

function isDefaultTitle(opts: Opt[]): boolean {
  return opts.length === 1 && opts[0].values.length === 1 && /^default title$/i.test(opts[0].values[0]);
}

/* ------------------------------------------------------------------ */
/* Lojas                                                               */
/* ------------------------------------------------------------------ */

type StoreCtx = {
  id: string;
  name: string;
  gql: AdminGql;
  locale: string;
  lang: string;
  currency: string;
  pubs: string[];
  templateSuffix: string | null;
  titles: string[];
  types: string[];
};

async function storeCtx(store: StoreLean): Promise<StoreCtx> {
  const gql = adminGqlFor(store);
  const info = await shopLocale(gql);
  const d = await gql<{
    products: { nodes: Array<{ title: string; productType: string; templateSuffix: string | null; tags: string[] }> };
  }>(`{ products(first:25, sortKey:CREATED_AT, reverse:true){ nodes{ title productType templateSuffix tags } } }`);
  const nodes = d.products.nodes;
  const model = nodes.find((n) => n.tags.includes("10DESCONTO")) ?? nodes[0];
  return {
    id: String(store._id),
    name: info.name || store.name,
    gql,
    locale: info.locale,
    lang: info.locale.slice(0, 2).toLowerCase(),
    currency: info.currency,
    pubs: await publicationIds(gql),
    templateSuffix: model?.templateSuffix ?? null,
    titles: nodes.slice(0, 8).map((n) => n.title),
    types: [...new Set(nodes.map((n) => n.productType).filter(Boolean))].slice(0, 12),
  };
}

function copyStore(ctx: StoreCtx): CopyStore {
  return {
    key: ctx.id,
    name: ctx.name,
    locale: ctx.locale,
    currency: ctx.currency,
    closing: CLOSING[ctx.lang] ?? "",
    titles: ctx.titles,
    types: ctx.types,
    optionNames: OPTION_NAMES[ctx.lang],
    ukSizes: ctx.currency === "GBP",
  };
}

export async function rateBetween(from: string, to: string): Promise<number> {
  const f = from.toUpperCase();
  const t = to.toUpperCase();
  if (f === t) return 1;
  const fixed = FIXED_RATES[`${f}>${t}`];
  if (fixed) return fixed;
  return (await convertToBaseCurrency(1, f, t, new Date().toISOString().slice(0, 10))).fxRate;
}

/** Nomes e valores das opções para uma loja, alinhados com `ref` (mesma ordem). */
function storeOptions(ref: Opt[], copy: ProductCopy | undefined, ctx: StoreCtx): Opt[] {
  if (isDefaultTitle(ref)) return ref;
  const fixed = OPTION_NAMES[ctx.lang];
  return ref.map((o, i) => {
    const kind = optionKind(o.name);
    const c = copy?.options[i];
    let name = (kind && fixed?.[kind]) || c?.name?.trim() || o.name;
    if (ctx.lang === "en" && /^color$/i.test(name)) name = "Colour";
    let values = c && c.values.length === o.values.length ? c.values.map((v, j) => v.trim() || o.values[j]) : o.values;
    if (kind === "size" && ctx.currency === "GBP") values = values.map(toUkSize);
    if (new Set(values).size !== values.length) values = o.values;
    return { name, values };
  });
}

/* ------------------------------------------------------------------ */
/* Origem (concorrente)                                                */
/* ------------------------------------------------------------------ */

type PublicFull = {
  id: number | string;
  title: string;
  handle: string;
  body_html: string | null;
  product_type: string | null;
  options?: Array<{ name: string; values: string[] }>;
  variants: Array<{
    option1: string | null;
    option2: string | null;
    option3: string | null;
    price: string;
    compare_at_price: string | null;
    image_id: number | string | null;
  }>;
  images?: Array<{ id: number | string; src: string }>;
};

const abs = (u: string) => (u.startsWith("//") ? `https:${u}` : u);

function fetchFull(src: { domain: string; handle: string; prefix?: string }): Promise<PublicFull> {
  return fetchSourceProductJson<PublicFull>(src.domain, src.handle, src.prefix ?? "");
}

function sourceForCopy(f: PublicFull): CopySource {
  return {
    kind: "source",
    title: f.title,
    descriptionHtml: (f.body_html ?? "").slice(0, 8000),
    productType: f.product_type ?? "",
    options: (f.options ?? []).map((o) => ({ name: o.name, values: o.values.map(String) })),
  };
}

const currencyCache = new Map<string, string>();

/** Moeda da loja de origem (por defeito EUR). */
export async function sourceCurrency(domain: string): Promise<string> {
  const hit = currencyCache.get(domain);
  if (hit) return hit;
  let cur = "EUR";
  try {
    const res = await fetch(`https://${domain}/meta.json`, { headers: { "User-Agent": UA }, cache: "no-store" });
    if (res.ok) {
      const j = (await res.json()) as { currency?: string };
      if (j.currency && /^[A-Z]{3}$/.test(j.currency)) cur = j.currency;
    }
  } catch {
    /* fica EUR */
  }
  currencyCache.set(domain, cur);
  return cur;
}

/* ------------------------------------------------------------------ */
/* Shopify                                                             */
/* ------------------------------------------------------------------ */

type BaseProduct = {
  id: string;
  title: string;
  handle: string;
  descriptionHtml: string;
  productType: string;
  tags: string[];
  options: Opt[];
  variants: {
    nodes: Array<{
      price: string;
      compareAtPrice: string | null;
      selectedOptions: Array<{ name: string; value: string }>;
      media: { nodes: Array<{ image?: { url: string } | null }> };
    }>;
  };
  media: { nodes: Array<{ status: string; image?: { url: string } | null }> };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Lê o produto da loja base; com `waitImages`, espera que as imagens fiquem prontas (até ~30 s). */
async function readBase(gql: AdminGql, id: string, waitImages: boolean): Promise<BaseProduct> {
  for (let attempt = 0; ; attempt++) {
    const d = await gql<{ product: BaseProduct | null }>(
      `query($id:ID!){ product(id:$id){ id title handle descriptionHtml productType tags options{ name values }
        variants(first:150){ nodes{ price compareAtPrice selectedOptions{ name value } media(first:1){ nodes{ ... on MediaImage{ image{ url } } } } } }
        media(first:50){ nodes{ status ... on MediaImage{ image{ url } } } } } }`,
      { id },
    );
    if (!d.product) throw new Error("O produto já não existe na loja base.");
    const ready = d.product.media.nodes.every((m) => m.status === "READY" && m.image?.url);
    if (!waitImages || ready || attempt >= 9) return d.product;
    await sleep(3000);
  }
}

const PRODUCT_SET = `mutation($input:ProductSetInput!){ productSet(synchronous:true, input:$input){
  product{ id handle } userErrors{ field message } } }`;

async function productSet(gql: AdminGql, input: Record<string, unknown>): Promise<{ id: string; handle: string }> {
  for (let attempt = 0; attempt < 2; attempt++) {
    const d = await gql<{
      productSet: {
        product: { id: string; handle: string } | null;
        userErrors: Array<{ field?: string[] | null; message: string }>;
      };
    }>(PRODUCT_SET, { input });
    const errs = d.productSet.userErrors;
    if (!errs.length && d.productSet.product) return d.productSet.product;
    // Handle já usado: deixa a Shopify escolher outro.
    if (attempt === 0 && input.handle && errs.some((e) => /handle/i.test(e.message) || e.field?.includes("handle"))) {
      delete input.handle;
      continue;
    }
    throw new Error(userErrorsMessage(errs) ?? "O produto não foi criado.");
  }
  throw new Error("O produto não foi criado.");
}

function cleanHandle(h: string): string {
  return h
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 200);
}

function listingFields(copy: ProductCopy, ctx: StoreCtx, tags: string[]) {
  const input: Record<string, unknown> = {
    title: copy.title.trim(),
    descriptionHtml: copy.descriptionHtml,
    productType: copy.productType.trim(),
    vendor: ctx.name,
    status: "ACTIVE",
    tags,
    seo: { title: copy.seoTitle.slice(0, 70), description: copy.seoDescription.slice(0, 320) },
  };
  const handle = cleanHandle(copy.handle || copy.title);
  if (handle) input.handle = handle;
  if (ctx.templateSuffix) input.templateSuffix = ctx.templateSuffix;
  return input;
}

/** Coleções com aprovação: rascunho sem canais, fotografias do fornecedor (null = as da origem) e preço mínimo (null = custo por aceitar). */
type DraftMode = { photos: string[] | null; floor: number | null };

/** Cria o produto na loja base a partir da origem. */
async function createInBase(
  ctx: StoreCtx,
  src: PublicFull,
  copy: ProductCopy,
  rate: number,
  tags: string[],
  draft: DraftMode | null = null,
): Promise<string> {
  const ref: Opt[] = (src.options ?? []).map((o) => ({ name: o.name, values: o.values.map(String) }));
  const opts = storeOptions(ref, copy, ctx);
  const images = draft?.photos ?? (src.images ?? []).slice(0, MAX_IMAGES).map((i) => abs(i.src));
  const imageById = new Map((src.images ?? []).map((i) => [String(i.id), abs(i.src)]));
  const variants = src.variants.map((v) => {
    const vals = [v.option1, v.option2, v.option3];
    const pr = atLeast(housePrice(Number(v.price), v.compare_at_price ? Number(v.compare_at_price) : null, rate), draft?.floor ?? null);
    const img = v.image_id != null ? imageById.get(String(v.image_id)) : undefined;
    return {
      optionValues: ref.map((o, i) => {
        const j = o.values.indexOf(String(vals[i] ?? ""));
        return { optionName: opts[i].name, name: j >= 0 ? opts[i].values[j] : String(vals[i] ?? "") };
      }),
      price: pr.price.toFixed(2),
      compareAtPrice: pr.compareAt != null ? pr.compareAt.toFixed(2) : null,
      inventoryItem: { tracked: false },
      ...(img && images.includes(img) ? { file: { originalSource: img, contentType: "IMAGE", alt: copy.title } } : {}),
    };
  });
  const input = {
    ...listingFields(copy, ctx, tags),
    productOptions: opts.map((o) => ({ name: o.name, values: o.values.map((name) => ({ name })) })),
    variants,
    files: images.map((url) => ({ originalSource: url, contentType: "IMAGE", alt: copy.title })),
    ...(draft ? { status: "DRAFT" } : {}),
  };
  const p = await productSet(ctx.gql, input);
  if (!draft) await publishEverywhere(ctx.gql, [p.id], ctx.pubs);
  return p.id;
}

/** Cria o produto noutra loja a partir do da base (imagens do CDN da base, mesma ordem). */
async function createInStore(
  ctx: StoreCtx,
  base: BaseProduct,
  copy: ProductCopy,
  rate: number,
  tags: string[],
): Promise<string> {
  const opts = storeOptions(base.options, copy, ctx);
  const files = base.media.nodes.map((m) => m.image?.url).filter((u): u is string => !!u);
  const variants = base.variants.nodes.map((v) => {
    const pr = housePrice(Number(v.price), v.compareAtPrice ? Number(v.compareAtPrice) : null, rate);
    const img = v.media.nodes[0]?.image?.url;
    return {
      optionValues: v.selectedOptions.map((so) => {
        const i = base.options.findIndex((o) => o.name === so.name);
        const j = i >= 0 ? base.options[i].values.indexOf(so.value) : -1;
        return { optionName: opts[i]?.name ?? so.name, name: (j >= 0 ? opts[i].values[j] : undefined) ?? so.value };
      }),
      price: pr.price.toFixed(2),
      compareAtPrice: pr.compareAt != null ? pr.compareAt.toFixed(2) : null,
      inventoryItem: { tracked: false },
      ...(img && files.includes(img) ? { file: { originalSource: img, contentType: "IMAGE", alt: copy.title } } : {}),
    };
  });
  const input = {
    ...listingFields(copy, ctx, tags),
    productOptions: opts.map((o) => ({ name: o.name, values: o.values.map((name) => ({ name })) })),
    variants,
    files: files.map((url) => ({ originalSource: url, contentType: "IMAGE", alt: copy.title })),
  };
  const p = await productSet(ctx.gql, input);
  await publishEverywhere(ctx.gql, [p.id], ctx.pubs);
  return p.id;
}

/* ------------------------------------------------------------------ */
/* Coleção própria                                                     */
/* ------------------------------------------------------------------ */

function bareHost(h: string) {
  return h.toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, "").replace(/^www\./, "");
}

/** Loja do workspace a que pertence um domínio, ou null (loja de concorrente). */
export async function findOwnStore(domain: string, workspaceId: string) {
  await connectToDatabase();
  const stores = (await Store.find({ workspaceId, platform: "shopify", deletedAt: null }).lean()) as Array<
    StoreLean & { displayUrl?: string | null }
  >;
  const host = bareHost(domain);
  return stores.find((s) => [s.shopDomain, s.displayUrl].some((d) => d && bareHost(d) === host)) ?? null;
}

type OwnCollectionNode = {
  id: string;
  title: string;
  handle: string;
  ruleSet: { appliedDisjunctively: boolean; rules: Array<{ column: string; relation: string; condition: string }> } | null;
};
const COLLECTION_FIELDS = "id title handle ruleSet{ appliedDisjunctively rules{ column relation condition } }";

/**
 * Lê o link de uma coleção das lojas do workspace, ou de um produto delas, e
 * devolve a etiqueta que alimenta a coleção. Só coleções automáticas por
 * etiqueta (é assim que os produtos entram). Com o link de um produto, usa a
 * coleção que vem no link ou, se não vier, a única em que o produto está.
 */
export async function resolveOwnCollection(
  url: string,
  workspaceId: string,
): Promise<{ tag: string; title: string; storeId: string; collectionId: string }> {
  const link = parseSourceLink(url);
  if (!link) throw new Error("O link tem de ser de uma coleção (…/collections/nome) ou de um produto (…/products/nome).");
  const store = await findOwnStore(link.domain, workspaceId);
  if (!store) throw new Error("Esse link não é de nenhuma das suas lojas.");
  const gql = adminGqlFor(store);

  const collectionHandle = link.kind === "collection" ? link.handle : collectionInProductLink(url);
  if (collectionHandle) {
    const d = await gql<{ collections: { nodes: OwnCollectionNode[] } }>(
      `query($q:String!){ collections(first:5, query:$q){ nodes{ ${COLLECTION_FIELDS} } } }`,
      { q: `handle:${collectionHandle}` },
    );
    const c = d.collections.nodes.find((n) => n.handle === collectionHandle);
    const tag = c ? collectionTagRule(c.ruleSet) : "";
    if (c && tag) return { tag, title: c.title, storeId: String(store._id), collectionId: c.id };
    // Num link de produto, a coleção do endereço pode ser «all» ou uma manual: procura-se pelo produto.
    if (link.kind === "collection" && !c) throw new Error(`Não encontrei a coleção «${collectionHandle}» em ${store.name}.`);
    if (link.kind === "collection" && c) {
      throw new Error(
        `A coleção «${c.title}» não é automática por etiqueta. A importação precisa de uma coleção com a regra «etiqueta é igual a …».`,
      );
    }
  }

  const d = await gql<{
    products: { nodes: Array<{ handle: string; title: string; collections: { nodes: OwnCollectionNode[] } }> };
  }>(
    `query($q:String!){ products(first:5, query:$q){ nodes{ handle title collections(first:50){ nodes{ ${COLLECTION_FIELDS} } } } } }`,
    { q: `handle:${link.handle}` },
  );
  const product = d.products.nodes.find((n) => n.handle === link.handle);
  if (!product) throw new Error(`Não encontrei o produto «${link.handle}» em ${store.name}.`);
  const options = product.collections.nodes.filter((c) => collectionTagRule(c.ruleSet));
  if (!options.length) {
    throw new Error(`O produto «${product.title}» não está em nenhuma coleção automática por etiqueta. Cole o link da coleção.`);
  }
  if (options.length > 1) {
    const names = options.slice(0, 6).map((c) => `«${c.title}»`).join(", ");
    throw new Error(`O produto «${product.title}» está em ${options.length} coleções: ${names}. Cole o link da que quer usar.`);
  }
  const [c] = options;
  return { tag: collectionTagRule(c.ruleSet), title: c.title, storeId: String(store._id), collectionId: c.id };
}

/* ------------------------------------------------------------------ */
/* Passo de importação                                                 */
/* ------------------------------------------------------------------ */

type SourceRef = {
  key: string;
  domain: string;
  handle: string;
  prefix: string;
  sourceId: string;
  title: string;
  imageUrl: string;
};

function orderedSources(build: { sources: Array<{ kind: string; products?: Array<Record<string, unknown>> | null }> }): SourceRef[] {
  const out: SourceRef[] = [];
  const seen = new Set<string>();
  const visit = (l: { products?: Array<Record<string, unknown>> | null }) => {
    for (const p of l.products ?? []) {
      const key = String(p.key ?? "");
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push({
        key,
        domain: key.split(":")[0],
        handle: String(p.handle ?? ""),
        prefix: String(p.prefix ?? ""),
        sourceId: String(p.sourceId ?? ""),
        title: String(p.title ?? ""),
        imageUrl: String(p.imageUrl ?? ""),
      });
    }
  };
  build.sources.filter((l) => l.kind === "product").forEach(visit);
  build.sources.filter((l) => l.kind === "collection").forEach(visit);
  return out;
}

async function draftMode(piece: BuildPieceDoc, gql: AdminGql, store: StoreLean, currency: string, sourcePhotos: boolean): Promise<DraftMode> {
  if (!piece.photos.length && !sourcePhotos) throw new Error("Faltam as fotografias do fornecedor.");
  const photos: string[] = [];
  for (const p of piece.photos.slice(0, MAX_IMAGES)) {
    const url = p.url || (p.fileId ? (await waitForImage(gql, p.fileId, 3)).url : "");
    if (!url) throw new Error("As fotografias do fornecedor ainda estão a ser processadas. Tente outra vez daqui a um minuto.");
    photos.push(url);
  }
  const cost = acceptedCost(piece);
  return { photos: photos.length ? photos : null, floor: cost == null ? null : floorPrice(cost, { currency, feeEur: await priceEuFeeEur(store as never) }) };
}

/**
 * Faz o que couber num pedido e devolve o progresso. O navegador chama outra
 * vez enquanto `more` for true. `canUse` filtra as lojas a que o utilizador tem acesso.
 */
export async function importStep(
  buildId: string,
  workspaceId: string,
  runId: string,
  canUse: (storeId: string) => boolean,
  /** Tempo máximo deste passo (por defeito o do pedido do navegador). */
  budgetMs: number = STEP_BUDGET_MS,
): Promise<ImportProgress> {
  const started = Date.now();
  const left = () => budgetMs - (Date.now() - started);
  await connectToDatabase();
  let build = await CollectionBuild.findOne({ _id: buildId, workspaceId, deletedAt: null });
  if (!build) throw new Error("Montagem não encontrada.");
  if (!build.sources.length) throw new Error("Cole primeiro os links dos produtos ou coleções a importar.");

  // 1. Ler os links ainda por ler.
  if (build.sources.some((s) => !s.fetchedAt)) {
    build = await refreshSources(buildId, workspaceId);
  }
  const flow = Boolean(build.approvalFlow);
  if (flow && (build.publishedAt || build.publication)) throw new Error("Esta coleção já teve o sim final: não se acrescentam produtos.");
  const pieces = flow ? new Map((await BuildPiece.find({ buildId: build._id }).lean()).map((p) => [p.key, p])) : null;
  // Com aprovação, só entram as peças escolhidas, e não a coleção de origem inteira.
  const sources = orderedSources(build as never).filter((s) => !pieces || pieces.has(s.key));
  if (!sources.length) {
    const errs = build.sources.map((s) => s.error).filter(Boolean);
    throw new Error(errs.length ? `Não deu para ler os links: ${errs.join(" · ")}` : "Os links não têm produtos.");
  }

  // 2. Ver o que já existe na loja base (uma vez por conjunto de links).
  const keysSig = sources.map((s) => s.key).join(",");
  if (build.importCheckedKeys !== keysSig) {
    await matchBuild(buildId, workspaceId);
    await CollectionBuild.updateOne({ _id: buildId }, { $set: { importCheckedKeys: keysSig } });
    return progress(await reload(buildId), "checked", true, "Vi o que já existe na loja. A importar…");
  }

  // Lojas: a principal é a base; as outras são as escolhidas (por defeito todas).
  const allStores = (await Store.find({
    workspaceId,
    platform: "shopify",
    deletedAt: null,
    status: { $ne: "archived" },
    credentials: { $exists: true, $ne: null },
  }).lean()) as StoreLean[];
  const baseStore = allStores.find((s) => String(s._id) === String(build!.storeId));
  if (!baseStore) throw new Error("A loja principal não tem ligação à Shopify.");
  const chosen = build.importStoresChosen ? new Set(build.importStoreIds.map(String)) : null;
  // Com aprovação, só a loja principal: as outras publicariam sem o sim final.
  const otherStores = flow ? [] : allStores.filter(
    (s) => String(s._id) !== String(baseStore._id) && canUse(String(s._id)) && (!chosen || chosen.has(String(s._id))),
  );
  const ctxCache = new Map<string, Promise<StoreCtx>>();
  const ctxOf = (s: StoreLean) => {
    const k = String(s._id);
    if (!ctxCache.has(k)) {
      const chosenTpl = ((build!.importTemplates ?? {}) as Record<string, string>)[k];
      ctxCache.set(
        k,
        storeCtx(s).then((c) => (typeof chosenTpl === "string" ? { ...c, templateSuffix: chosenTpl || null } : c)),
      );
    }
    return ctxCache.get(k)!;
  };

  // Itens pela ordem final.
  const existingItems = new Map(((build.importItems ?? []) as ImportItem[]).map((i) => [i.sourceKey, i]));
  const items: ImportItem[] = sources.map(
    (s) => existingItems.get(s.key) ?? { sourceKey: s.key, title: s.title, imageUrl: s.imageUrl, status: "pending" },
  );
  const lotTag = build.tag;
  const collTag = build.importCollectionTag || build.tag;
  const productTag = String((build as { productTag?: string }).productTag ?? "").trim();
  const extraTags = [...new Set([lotTag, collTag, ...(productTag ? [productTag] : [])])];

  const save = async () => {
    build!.set("importItems", items);
    build!.markModified("importItems");
    await build!.save();
  };

  // Dados das lojas para o Claude do chat (língua, estilo, nomes das opções).
  const base = await ctxOf(baseStore);
  const others = await Promise.all(otherStores.map(ctxOf));
  build.importStoreInfo = Object.fromEntries([base, ...others].map((c) => [c.id, copyStore(c)]));
  build.markModified("importStoreInfo");

  // 3. Produto a produto. Sem texto de uma loja, o produto fica à espera do Claude do chat.
  const awaitCopy = async (item: ImportItem, source: CopySource, stores: StoreCtx[]) => {
    item.copySource = source;
    item.needStores = stores.map((s) => s.id);
    item.status = "awaiting_copy";
    item.error = "";
    await save();
  };

  for (const item of items) {
    if (item.status === "done") continue;
    if (item.status === "error" && item.runId === runId) continue;
    if (left() < 25_000) break;
    const src = sources.find((s) => s.key === item.sourceKey)!;
    try {
      item.stores ??= {};
      item.copies ??= {};
      if (item.status === "awaiting_copy") item.status = "pending";

      const matched = build.matches.find((m) => m.sourceKey === item.sourceKey && m.method !== "import");
      if (!item.baseProductId && matched) {
        item.baseProductId = matched.productId;
        item.existing = true;
      }

      if (!item.baseProductId) {
        // Novo: precisa do texto de todas as lojas.
        let need = [base, ...others].filter((c) => !item.copies![c.id]);
        if (flow && need.length) {
          // Coleção validada: o texto da origem fica como está. Só espera por um assistente se for preciso traduzir ou tirar alguma coisa.
          if (item.copySource?.kind !== "source" || !item.copyFix) {
            const [full, from] = await Promise.all([fetchFull(src), fetchSourceStore(src.domain, src.prefix ?? "")]);
            item.sourceBrands = sourceBrands(src.domain, from.name);
            const { copy, fix } = validatedCopy({ ...sourceForCopy(full), descriptionHtml: full.body_html ?? "" }, item.sourceBrands, base, from.lang);
            item.copyFix = fix;
            item.copySource = { ...sourceForCopy(full), title: copy.title, descriptionHtml: copy.descriptionHtml.slice(0, 8000) };
            if (!fix.length) item.copies[base.id] = copy;
          }
          need = need.filter((c) => !item.copies![c.id]);
        }
        if (need.length) {
          const source =
            item.copySource?.kind === "source" ? item.copySource : sourceForCopy(await fetchFull(src));
          await awaitCopy(item, source, need);
          continue;
        }
        if (left() < PER_PRODUCT_MS) break;
        const full = await fetchFull(src);
        const draft = pieces ? await draftMode(pieces.get(src.key)!, base.gql, baseStore, base.currency, Boolean(build.importSourcePhotos)) : null;
        if (!item.jel) {
          item.jel = (await allocateJelCodes(1, { buildId: build._id, storeId: baseStore._id })).codes[0];
          await save();
        }
        const rate = await rateBetween(await sourceCurrency(src.domain), base.currency);
        const tags = [...new Set(["10DESCONTO", ...extraTags, item.jel, `source-${src.sourceId}`])];
        const id = await createInBase(base, full, item.copies[base.id], rate, tags, draft);
        item.baseProductId = id;
        item.stores[base.id] = id;
        build.matches.push({ sourceKey: item.sourceKey, productId: id, method: "import" });
        await jelCol().updateOne({ code: item.jel }, { $set: { productId: id } });
        await save();
      } else if (!item.baseTagged) {
        // Já existia: só etiquetas (JEL e coleção).
        const d = await base.gql<{ product: { tags: string[] } | null }>(`query($id:ID!){ product(id:$id){ tags } }`, {
          id: item.baseProductId,
        });
        if (!d.product) throw new Error("O produto que já existia foi apagado da loja base.");
        item.jel = jelCodeFromTags(d.product.tags) ?? item.jel;
        if (!item.jel) item.jel = (await allocateJelCodes(1, { buildId: build._id, storeId: baseStore._id })).codes[0];
        await addTags(base.gql, [{ id: item.baseProductId, tags: [...extraTags, item.jel] }]);
        await jelCol().updateOne({ code: item.jel }, { $set: { productId: item.baseProductId } });
        item.stores[base.id] = item.baseProductId;
        item.baseTagged = true;
        await save();
      }

      // Outras lojas: as que já têm o produto (pelo JEL) só recebem a etiqueta.
      const missingOthers = others.filter((o) => !item.stores![o.id]);
      let baseP = await readBase(base.gql, item.baseProductId!, false);
      item.baseTitle = baseP.title;
      item.baseHandle = baseP.handle;
      item.baseImage = baseP.media.nodes[0]?.image?.url ?? item.imageUrl;
      item.basePrice = Number(baseP.variants.nodes[0]?.price ?? 0) || 0;
      for (const o of missingOthers) {
        const found = (await findByJel(o.gql, [item.jel!]))[item.jel!];
        if (found) {
          await addTags(o.gql, [{ id: found, tags: extraTags }]);
          item.stores[o.id] = found;
        }
      }
      const toCreate = missingOthers.filter((o) => !item.stores![o.id]);
      const needCopy = toCreate.filter((o) => !item.copies![o.id]);
      if (needCopy.length) {
        // Produto que já existia na base: o texto parte dele.
        await awaitCopy(
          item,
          {
            kind: "base",
            title: baseP.title,
            descriptionHtml: baseP.descriptionHtml.slice(0, 8000),
            productType: baseP.productType,
            options: baseP.options,
          },
          needCopy,
        );
        continue;
      }
      if (toCreate.length) {
        if (left() < 30_000 + 15_000 * toCreate.length) break;
        baseP = await readBase(base.gql, item.baseProductId!, true);
        const tags = [...new Set([...baseP.tags.filter((t) => !/^source-/i.test(t)), ...extraTags, item.jel!])];
        for (const o of toCreate) {
          const rate = await rateBetween(base.currency, o.currency);
          item.stores[o.id] = await createInStore(o, baseP, item.copies[o.id], rate, tags);
          await save();
        }
      }
      item.status = "done";
      item.error = "";
      item.needStores = [];
    } catch (e) {
      item.status = "error";
      item.error = e instanceof Error ? e.message : "Erro ao importar.";
      item.runId = runId;
    }
    await save();
  }
  await save();

  const pending = items.filter((i) => i.status !== "done");
  if (pending.length) {
    const retry = pending.some((i) => i.status === "pending" || (i.status === "error" && i.runId !== runId));
    if (retry) return progress(build, "products", true, "A importar…");
    const waiting = pending.filter((i) => i.status === "awaiting_copy").length;
    if (waiting) {
      return progress(
        build,
        "products",
        false,
        `Faltam os textos de ${waiting} ${waiting === 1 ? "produto" : "produtos"}. No chat do Claude, peça: «escreve os textos da ${build.tag}». Quando os textos ficarem completos, a importação continua sozinha (não precisa de deixar esta página aberta).`,
      );
    }
    return progress(build, "products", false, "Alguns produtos falharam.");
  }
  if (left() < 90_000) return progress(build, "products", true, "A preparar as coleções…");

  // 4. Coleção e ordem em cada loja.
  const all = [base, ...others];
  // Nome da coleção por loja (do Claude, se o escreveu; senão o nome da pasta).
  const titles = (build.importCollectionTitles ?? {}) as Record<string, string>;

  const byBase = new Map(items.map((i) => [i.baseProductId!, i]));
  const { order } = buildFinalOrder(
    build.sources.map((l) => ({
      kind: l.kind as "collection" | "product",
      products: (l.products ?? []).map((p) => ({
        key: p.key,
        handle: p.handle ?? "",
        title: p.title ?? "",
        imageUrl: p.imageUrl ?? "",
        price: p.price ?? 0,
      })),
    })),
    new Map(items.map((i) => [i.sourceKey, i.baseProductId!])),
  );
  const notes: string[] = [];
  const collectionUrls: Record<string, string> = {};
  for (const c of all) {
    const ids = order.map((id) => (c.id === base.id ? id : byBase.get(id)?.stores?.[c.id])).filter((x): x is string => !!x);
    const target = build.targets.find((t) => String(t.storeId) === c.id);
    const existingId =
      c.id === base.id
        ? build.importCollectionId && build.importCollectionTag === collTag
          ? build.importCollectionId
          : build.collectionId
        : (target?.collectionId ?? "");
    const collectionId = await ensureSmartCollection(c.gql, {
      existingId,
      tag: collTag,
      draft: flow,
      title: titles[c.id] || originTitle(build),
    });
    const notYet = await reorderCollection(c.gql, collectionId, ids);
    const url = await collectionPublicUrl(c.gql, collectionId);
    if (url) collectionUrls[c.id] = url;
    const note = notYet ? `${notYet} produtos ainda não tinham entrado na coleção; importe outra vez daqui a 1 minuto para os ordenar.` : "";
    if (note) notes.push(`${c.name}: ${note}`);
    if (c.id === base.id) {
      build.collectionId = collectionId;
    } else {
      const productIds = Object.fromEntries(
        items.filter((i) => i.jel && i.stores?.[c.id]).map((i) => [i.jel!, i.stores![c.id]]),
      );
      const t = {
        storeId: new mongoose.Types.ObjectId(c.id),
        status: "applied" as const,
        translation: null,
        collectionId,
        productIds,
        lastError: note,
        appliedAt: new Date(),
      };
      if (target) Object.assign(target, t);
      else build.targets.push(t);
    }
  }
  build.set(
    "plan",
    order.map((id) => {
      const i = byBase.get(id)!;
      return {
        productId: id,
        jel: i.jel ?? "",
        title: i.baseTitle ?? i.title,
        handle: i.baseHandle ?? "",
        imageUrl: i.baseImage ?? i.imageUrl,
        price: i.basePrice ?? 0,
        sourceKey: i.sourceKey,
        method: i.existing ? "existing" : "import",
      };
    }),
  );
  build.set("importCollectionUrls", collectionUrls);
  build.appliedAt = new Date();
  build.importedAt = new Date();
  build.markModified("targets");
  await save();
  return progress(
    build,
    "finished",
    false,
    notes.length ? `Importação concluída. ${notes.join(" ")}` : `Importação concluída em ${all.length} ${all.length === 1 ? "loja" : "lojas"}.`,
  );
}

/** Link público da coleção na loja (domínio principal + handle). */
async function collectionPublicUrl(gql: AdminGql, collectionId: string): Promise<string> {
  try {
    const d: {
      collection: { handle: string; onlineStoreUrl: string | null } | null;
      shop: { primaryDomain: { url: string } };
    } = await gql(
      `query($id:ID!){ collection(id:$id){ handle onlineStoreUrl } shop{ primaryDomain{ url } } }`,
      { id: collectionId },
    );
    if (!d.collection) return "";
    return d.collection.onlineStoreUrl || `${d.shop.primaryDomain.url.replace(/\/$/, "")}/collections/${d.collection.handle}`;
  } catch {
    return "";
  }
}

/** Nome da coleção de origem. Nas validadas, sem o nome da loja de onde veio. */
function originTitle(build: { approvalFlow?: boolean | null; importCollectionTitle?: string | null; title: string; sources: Array<{ kind: string; title?: string | null }>; importItems?: unknown }): string {
  const title = build.importCollectionTitle || sourceCollectionTitle(build) || build.title;
  return build.approvalFlow ? cleanTitle(title, [...new Set(((build.importItems ?? []) as ImportItem[]).flatMap((i) => i.sourceBrands ?? []))]) : title;
}

async function reload(buildId: string) {
  const b = await CollectionBuild.findById(buildId);
  if (!b) throw new Error("Montagem não encontrada.");
  return b;
}

function progress(
  doc: unknown,
  phase: ImportProgress["phase"],
  more: boolean,
  message: string,
): ImportProgress {
  const build = doc as {
    importItems?: ImportItem[] | null;
    sources: Array<{ products?: Array<{ key: string }> | null }>;
    approvalFlow?: boolean;
  };
  const items = build.importItems ?? [];
  const total = build.approvalFlow ? items.length : new Set(build.sources.flatMap((s) => (s.products ?? []).map((p) => p.key))).size;
  return {
    more,
    phase,
    total,
    done: items.filter((i) => i.status === "done").length,
    errors: items.filter((i) => i.status === "error").map((i) => ({ title: i.title, error: i.error ?? "" })),
    awaiting: items.filter((i) => i.status === "awaiting_copy").length,
    message,
  };
}

/* ------------------------------------------------------------------ */
/* Textos pelo Claude do chat (MCP)                                    */
/* ------------------------------------------------------------------ */

/**
 * Produtos à espera de texto: o texto de origem, as lojas (língua, frase de
 * fecho, estilo) e as regras. Poucos de cada vez para a resposta não ser enorme.
 */
export async function pendingImportCopies(tag?: string, limit = 6, only: { workspaceId?: mongoose.Types.ObjectId; approvalFlow?: true } = {}) {
  await connectToDatabase();
  const q: Record<string, unknown> = { ...only, deletedAt: null, "importItems.status": "awaiting_copy" };
  if (tag) q.tag = new RegExp(`^${tag.replace(/[^A-Za-z0-9_-]/g, "")}$`, "i");
  const builds = await CollectionBuild.find(q).sort({ updatedAt: -1 }).limit(5).lean();
  return builds.map((b) => {
    const info = (b.importStoreInfo ?? {}) as Record<string, CopyStore>;
    const items = ((b.importItems ?? []) as ImportItem[]).filter((i) => i.status === "awaiting_copy");
    const titles = (b.importCollectionTitles ?? {}) as Record<string, string>;
    const noTitle = Object.values(info).filter((s) => !titles[s.key]);
    return {
      build_id: String(b._id),
      tag: b.tag,
      collection: originTitle(b),
      collection_titles_rule:
        "collection_titles: o nome da coleção de origem («" +
        originTitle(b) +
        "») traduzido para a língua de cada loja; numa loja com a mesma língua da origem fica igual.",
      rules: b.approvalFlow ? VALIDATED_RULES : COPY_RULES,
      stores: Object.values(info).map((s) => ({
        store: s.key,
        name: s.name,
        locale: s.locale,
        currency: s.currency,
        // Os textos validados não levam frase de fecho.
        closingPhrase: b.approvalFlow ? "" : s.closing,
        optionNames: s.optionNames ?? null,
        ukSizes: Boolean(s.ukSizes),
        exampleTitles: s.titles,
        existingProductTypes: s.types,
      })),
      collection_titles_needed: noTitle.map((s) => s.key),
      remaining: items.length,
      products: items.slice(0, limit).map((i) => ({
        source_key: i.sourceKey,
        for_stores: i.needStores ?? [],
        source: i.copySource,
        ...(b.approvalFlow ? { fix: i.copyFix ?? [] } : {}),
      })),
    };
  });
}

/**
 * Guarda os textos escritos pelo Claude. `products`: [{ source_key, stores: { <ID da loja>: texto } }].
 * Um produto com o texto de todas as lojas pedidas volta a «por importar».
 */
export async function saveImportCopies(
  buildId: string,
  products: Array<{ source_key: string; stores: Record<string, ProductCopy> }>,
  collectionTitles?: Record<string, string>,
  only: { workspaceId?: mongoose.Types.ObjectId; approvalFlow?: true } = {},
) {
  await connectToDatabase();
  const build = await CollectionBuild.findOne({ ...only, _id: buildId, deletedAt: null });
  if (!build) throw new Error("Montagem não encontrada.");
  const info = (build.importStoreInfo ?? {}) as Record<string, CopyStore>;
  const storeKey = (k: string) => {
    if (info[k]) return k;
    const hit = Object.values(info).find((s) => s.name.toLowerCase() === k.toLowerCase());
    return hit?.key ?? null;
  };
  const items = (build.importItems ?? []) as ImportItem[];
  const errors: string[] = [];
  let saved = 0;
  for (const p of products ?? []) {
    const item = items.find((i) => i.sourceKey === p.source_key);
    if (!item?.copySource) {
      errors.push(`${p.source_key}: não está à espera de texto`);
      continue;
    }
    item.copies ??= {};
    for (const [k, copy] of Object.entries(p.stores ?? {})) {
      const key = storeKey(k);
      if (!key) {
        errors.push(`${item.title}: loja «${k}» desconhecida`);
        continue;
      }
      const err = copyError(copy, item.copySource);
      if (err) {
        errors.push(`${item.title} (${info[key].name}): ${err}`);
        continue;
      }
      const clean = normalizeCopy(copy);
      const left = build.approvalFlow ? unwantedText(clean, item.sourceBrands ?? [], { currency: info[key].currency, lang: info[key].locale.slice(0, 2).toLowerCase() }) : [];
      if (left.length) {
        errors.push(`${item.title} (${info[key].name}): ${left.join(" ")}`);
        continue;
      }
      item.copies[key] = clean;
      saved += 1;
    }
    if ((item.needStores ?? []).every((k) => item.copies![k]) && item.status === "awaiting_copy") {
      item.status = "pending";
      item.needStores = [];
    }
  }
  if (collectionTitles && typeof collectionTitles === "object") {
    const titles = { ...((build.importCollectionTitles ?? {}) as Record<string, string>) };
    for (const [k, t] of Object.entries(collectionTitles)) {
      const key = storeKey(k);
      if (key && typeof t === "string" && t.trim()) titles[key] = t.trim();
    }
    build.importCollectionTitles = titles;
    build.markModified("importCollectionTitles");
  }
  build.set("importItems", items);
  build.markModified("importItems");
  await build.save();
  const remaining = items.filter((i) => i.status === "awaiting_copy").length;
  return {
    saved,
    remaining,
    errors,
    next: remaining
      ? "Ainda há produtos à espera: chame outra vez collection_import_pending."
      : `Textos completos. A importação da ${build.tag} continua sozinha no servidor: veja o estado com collection_import_run e, no fim, collection_import_report.`,
  };
}
