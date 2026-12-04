import "server-only";

import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { convertToBaseCurrency } from "@/lib/fx";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { FIXED_RATES, housePrice } from "@/lib/collection-build/pricing";
import { isSizeOptionName, toUkSize } from "@/lib/collection-build/uk-sizes";
import { jelCodeFromTags } from "@/lib/collection-build/jel-codes";
import { buildFinalOrder } from "@/lib/collection-build/ordering";
import { parseSourceLink } from "@/lib/collection-build/source-links";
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
} from "@/lib/collection-build/service";
import {
  addUsage,
  writeCollectionTitles,
  writeProductCopies,
  type ClaudeUsage,
  type CopySource,
  type CopyStore,
  type ProductCopy,
} from "@/lib/collection-build/claude-copy";

/**
 * Importação direta, como o Claude faz à mão:
 * 1. lê os links do concorrente e vê o que já existe na loja base;
 * 2. por produto: o Claude escreve os textos de cada loja, a app cria o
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
  status: "pending" | "done" | "error";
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
  /** Produto criado ou encontrado em cada loja (ID da loja → ID do produto). */
  stores?: Record<string, string>;
};

export type ImportProgress = {
  more: boolean;
  phase: "checked" | "products" | "finished";
  total: number;
  done: number;
  errors: Array<{ title: string; error: string }>;
  costUsd: number;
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

async function rateBetween(from: string, to: string): Promise<number> {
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

async function fetchFull(domain: string, handle: string): Promise<PublicFull> {
  const res = await fetch(`https://${domain}/products/${encodeURIComponent(handle)}.json`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`${domain} respondeu ${res.status} ao ler o produto.`);
  const json = (await res.json()) as { product?: PublicFull };
  if (!json.product) throw new Error("Produto não encontrado na loja de origem.");
  return json.product;
}

const currencyCache = new Map<string, string>();

/** Moeda da loja de origem (por defeito EUR). */
async function sourceCurrency(domain: string): Promise<string> {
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

/** Cria o produto na loja base a partir da origem. */
async function createInBase(
  ctx: StoreCtx,
  src: PublicFull,
  copy: ProductCopy,
  rate: number,
  tags: string[],
): Promise<string> {
  const ref: Opt[] = (src.options ?? []).map((o) => ({ name: o.name, values: o.values.map(String) }));
  const opts = storeOptions(ref, copy, ctx);
  const images = (src.images ?? []).slice(0, MAX_IMAGES).map((i) => abs(i.src));
  const imageById = new Map((src.images ?? []).map((i) => [String(i.id), abs(i.src)]));
  const variants = src.variants.map((v) => {
    const vals = [v.option1, v.option2, v.option3];
    const pr = housePrice(Number(v.price), v.compare_at_price ? Number(v.compare_at_price) : null, rate);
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
  };
  const p = await productSet(ctx.gql, input);
  await publishEverywhere(ctx.gql, [p.id], ctx.pubs);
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

/**
 * Lê o link de uma coleção das lojas do workspace e devolve a etiqueta que a
 * alimenta. Só coleções automáticas por etiqueta (é assim que os produtos entram).
 */
export async function resolveOwnCollection(
  url: string,
  workspaceId: string,
): Promise<{ tag: string; title: string; storeId: string; collectionId: string }> {
  const link = parseSourceLink(url);
  if (!link || link.kind !== "collection") throw new Error("O link da sua coleção tem de ser do tipo …/collections/nome.");
  await connectToDatabase();
  const stores = (await Store.find({ workspaceId, platform: "shopify", deletedAt: null }).lean()) as Array<
    StoreLean & { displayUrl?: string | null }
  >;
  const host = bareHost(link.domain);
  const store = stores.find((s) => [s.shopDomain, s.displayUrl].some((d) => d && bareHost(d) === host));
  if (!store) throw new Error("Esse link não é de nenhuma das suas lojas.");
  const gql = adminGqlFor(store);
  const d = await gql<{
    collections: {
      nodes: Array<{
        id: string;
        title: string;
        handle: string;
        ruleSet: { appliedDisjunctively: boolean; rules: Array<{ column: string; relation: string; condition: string }> } | null;
      }>;
    };
  }>(`query($q:String!){ collections(first:5, query:$q){ nodes{ id title handle ruleSet{ appliedDisjunctively rules{ column relation condition } } } } }`, {
    q: `handle:${link.handle}`,
  });
  const c = d.collections.nodes.find((n) => n.handle === link.handle);
  if (!c) throw new Error(`Não encontrei a coleção «${link.handle}» em ${store.name}.`);
  const rules = c.ruleSet?.rules ?? [];
  const tagRule = rules.find((r) => r.column === "TAG" && r.relation === "EQUALS");
  if (!c.ruleSet || !tagRule || (rules.length > 1 && !c.ruleSet.appliedDisjunctively)) {
    throw new Error(
      `A coleção «${c.title}» não é automática por etiqueta. A importação precisa de uma coleção com a regra «etiqueta é igual a …».`,
    );
  }
  return { tag: tagRule.condition, title: c.title, storeId: String(store._id), collectionId: c.id };
}

/* ------------------------------------------------------------------ */
/* Passo de importação                                                 */
/* ------------------------------------------------------------------ */

type SourceRef = { key: string; domain: string; handle: string; sourceId: string; title: string; imageUrl: string };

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

/**
 * Faz o que couber num pedido e devolve o progresso. O navegador chama outra
 * vez enquanto `more` for true. `canUse` filtra as lojas a que o utilizador tem acesso.
 */
export async function importStep(
  buildId: string,
  workspaceId: string,
  runId: string,
  canUse: (storeId: string) => boolean,
): Promise<ImportProgress> {
  const started = Date.now();
  const left = () => STEP_BUDGET_MS - (Date.now() - started);
  await connectToDatabase();
  let build = await CollectionBuild.findOne({ _id: buildId, workspaceId, deletedAt: null });
  if (!build) throw new Error("Montagem não encontrada.");
  if (!build.sources.length) throw new Error("Cole primeiro os links dos produtos ou coleções a importar.");

  // 1. Ler os links ainda por ler.
  if (build.sources.some((s) => !s.fetchedAt)) {
    build = await refreshSources(buildId, workspaceId);
  }
  const sources = orderedSources(build as never);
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
  const otherStores = allStores.filter(
    (s) => String(s._id) !== String(baseStore._id) && canUse(String(s._id)) && (!chosen || chosen.has(String(s._id))),
  );
  const ctxCache = new Map<string, Promise<StoreCtx>>();
  const ctxOf = (s: StoreLean) => {
    const k = String(s._id);
    if (!ctxCache.has(k)) ctxCache.set(k, storeCtx(s));
    return ctxCache.get(k)!;
  };

  // Itens pela ordem final.
  const existingItems = new Map(((build.importItems ?? []) as ImportItem[]).map((i) => [i.sourceKey, i]));
  const items: ImportItem[] = sources.map(
    (s) => existingItems.get(s.key) ?? { sourceKey: s.key, title: s.title, imageUrl: s.imageUrl, status: "pending" },
  );
  const lotTag = build.tag;
  const collTag = build.importCollectionTag || build.tag;
  const extraTags = collTag !== lotTag ? [lotTag, collTag] : [lotTag];
  let usage = (build.importUsage ?? null) as ClaudeUsage | null;

  const save = async () => {
    build!.set("importItems", items);
    build!.importUsage = usage;
    build!.markModified("importItems");
    build!.markModified("importUsage");
    await build!.save();
  };

  // 3. Produto a produto.
  for (const item of items) {
    if (item.status === "done") continue;
    if (item.status === "error" && item.runId === runId) continue;
    if (left() < PER_PRODUCT_MS) break;
    const src = sources.find((s) => s.key === item.sourceKey)!;
    try {
      const base = await ctxOf(baseStore);
      const others = await Promise.all(otherStores.map(ctxOf));
      item.stores ??= {};
      item.copies ??= {};

      const matched = build.matches.find((m) => m.sourceKey === item.sourceKey && m.method !== "import");
      if (!item.baseProductId && matched) {
        item.baseProductId = matched.productId;
        item.existing = true;
      }

      if (!item.baseProductId) {
        // Novo: textos de todas as lojas numa só chamada ao Claude.
        const full = await fetchFull(src.domain, src.handle);
        const need = [base, ...others].filter((c) => !item.copies![c.id]);
        if (need.length) {
          const r = await writeProductCopies(
            {
              title: full.title,
              descriptionHtml: full.body_html ?? "",
              productType: full.product_type ?? "",
              options: (full.options ?? []).map((o) => ({ name: o.name, values: o.values.map(String) })),
            },
            need.map(copyStore),
          );
          Object.assign(item.copies, r.copies);
          usage = addUsage(usage, r.usage);
          await save();
        }
        if (!item.jel) {
          item.jel = (await allocateJelCodes(1, { buildId: build._id, storeId: baseStore._id })).codes[0];
          await save();
        }
        const rate = await rateBetween(await sourceCurrency(src.domain), base.currency);
        const tags = [...new Set(["10DESCONTO", ...extraTags, item.jel, `source-${src.sourceId}`])];
        const id = await createInBase(base, full, item.copies[base.id], rate, tags);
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

      // Outras lojas.
      const missingOthers = others.filter((o) => !item.stores![o.id]);
      const baseP = await readBase(base.gql, item.baseProductId!, missingOthers.length > 0);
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
        // Produto que já existia na base: textos a partir dele.
        const source: CopySource = {
          title: baseP.title,
          descriptionHtml: baseP.descriptionHtml,
          productType: baseP.productType,
          options: baseP.options,
        };
        const r = await writeProductCopies(source, needCopy.map(copyStore));
        Object.assign(item.copies, r.copies);
        usage = addUsage(usage, r.usage);
        await save();
      }
      const tags = [
        ...new Set([...baseP.tags.filter((t) => !/^source-/i.test(t)), ...extraTags, item.jel!]),
      ];
      for (const o of toCreate) {
        const rate = await rateBetween(base.currency, o.currency);
        item.stores[o.id] = await createInStore(o, baseP, item.copies[o.id], rate, tags);
        await save();
      }
      item.status = "done";
      item.error = "";
    } catch (e) {
      item.status = "error";
      item.error = e instanceof Error ? e.message : "Erro ao importar.";
      item.runId = runId;
    }
    await save();
  }

  const pending = items.filter((i) => i.status !== "done");
  if (pending.length) {
    const retry = pending.some((i) => !(i.status === "error" && i.runId === runId));
    return progress(build, "products", retry, retry ? "A importar…" : "Alguns produtos falharam.");
  }
  if (left() < 90_000) return progress(build, "products", true, "A preparar as coleções…");

  // 4. Coleção e ordem em cada loja.
  const base = await ctxOf(baseStore);
  const others = await Promise.all(otherStores.map(ctxOf));
  const all = [base, ...others];
  let titles = (build.importCollectionTitles ?? {}) as Record<string, string>;
  const noTitle = all.filter((c) => !titles[c.id]);
  if (noTitle.length) {
    const r = await writeCollectionTitles(
      build.importCollectionTitle || build.title,
      noTitle.map((c) => ({ key: c.id, name: c.name, locale: c.locale })),
    );
    titles = { ...titles, ...r.titles };
    usage = addUsage(usage, r.usage);
    build.importCollectionTitles = titles;
    build.markModified("importCollectionTitles");
    await save();
  }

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
  for (const c of all) {
    const ids = order.map((id) => (c.id === base.id ? id : byBase.get(id)?.stores?.[c.id])).filter((x): x is string => !!x);
    const target = build.targets.find((t) => String(t.storeId) === c.id);
    const existingId =
      c.id === base.id
        ? build.importCollectionId && build.importCollectionTag === collTag
          ? build.importCollectionId
          : build.collectionId
        : (target?.collectionId ?? "");
    const collectionId = await ensureSmartCollection(c.gql, { existingId, tag: collTag, title: titles[c.id] ?? build.title });
    const notYet = await reorderCollection(c.gql, collectionId, ids);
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
    importUsage?: ClaudeUsage | null;
    sources: Array<{ products?: Array<{ key: string }> | null }>;
  };
  const items = build.importItems ?? [];
  const total = new Set(build.sources.flatMap((s) => (s.products ?? []).map((p) => p.key))).size;
  return {
    more,
    phase,
    total,
    done: items.filter((i) => i.status === "done").length,
    errors: items.filter((i) => i.status === "error").map((i) => ({ title: i.title, error: i.error ?? "" })),
    costUsd: build.importUsage?.costUsd ?? 0,
    message,
  };
}
