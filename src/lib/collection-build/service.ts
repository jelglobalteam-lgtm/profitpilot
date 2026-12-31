import "server-only";

import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { convertToBaseCurrency } from "@/lib/fx";
import { Store } from "@/models/Store";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";
import { buildFinalOrder, cheapestFirstWarning } from "@/lib/collection-build/ordering";
import { matchSourceProducts, type MatchCandidate } from "@/lib/collection-build/matching";
import {
  JEL_FLOOR,
  jelCodeFromTags,
  nextFreeJelCode,
  parseJelCode,
} from "@/lib/collection-build/jel-codes";
import { convertPrice } from "@/lib/collection-build/pricing";
import { isSizeOptionName, toUkSize } from "@/lib/collection-build/uk-sizes";
import { parseSourceLink } from "@/lib/collection-build/source-links";
import { isCurrentSignature } from "@/lib/collection-build/image-hash";
import {
  fetchSourceCollectionTitle,
  fetchSourceProducts,
  imageHashFromUrl,
  mapLimit,
} from "@/lib/collection-build/source-fetch";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";

type Json = Record<string, unknown>;
export type StoreLean = {
  _id: mongoose.Types.ObjectId;
  name: string;
  shopDomain?: string | null;
  credentials?: string | null;
  currency?: string | null;
  workspaceId?: unknown;
};

export async function loadStore(storeId: unknown): Promise<StoreLean> {
  await connectToDatabase();
  const s = (await Store.findOne({ _id: String(storeId), deletedAt: null }).lean()) as StoreLean | null;
  if (!s) throw new Error("Loja não encontrada.");
  return s;
}

/** Lojas Shopify com credenciais (para verificar códigos JEL em todas). */
async function loadAllShopifyStores(): Promise<StoreLean[]> {
  return (await Store.find({
    platform: "shopify",
    deletedAt: null,
    status: { $ne: "archived" },
    credentials: { $exists: true, $ne: null },
  }).lean()) as StoreLean[];
}

export async function loadBuild(buildId: string, workspaceId?: string) {
  await connectToDatabase();
  const q: Json = { _id: buildId, deletedAt: null };
  if (workspaceId) q.workspaceId = workspaceId;
  const build = await CollectionBuild.findOne(q);
  if (!build) throw new Error("Montagem não encontrada.");
  return build;
}

/* ------------------------------------------------------------------ */
/* Origem                                                              */
/* ------------------------------------------------------------------ */

export function newSourceLink(url: string) {
  const parsed = parseSourceLink(url);
  if (!parsed) {
    throw new Error("O link tem de ser de uma coleção (/collections/…) ou de um produto (/products/…).");
  }
  return { url: url.trim(), ...parsed, products: [], fetchedAt: null, error: "" };
}

/** Nome da primeira coleção de origem, para dar o mesmo nome à coleção criada. */
export function sourceCollectionTitle(build: { sources: Array<{ kind: string; title?: string | null }> }): string {
  return build.sources.find((s) => s.kind === "collection" && s.title?.trim())?.title?.trim() ?? "";
}

/** Lê do concorrente os produtos (e a ordem) de cada link ainda não lido, ou de todos. */
export async function refreshSources(buildId: string, workspaceId?: string, all = false) {
  const build = await loadBuild(buildId, workspaceId);
  for (const link of build.sources) {
    if (!all && link.fetchedAt) continue;
    try {
      const products = await fetchSourceProducts({
        kind: link.kind as "collection" | "product",
        domain: link.domain,
        handle: link.handle,
        url: link.url,
      });
      const known = new Map(
        (link.products ?? [])
          .filter((p) => isCurrentSignature(p.imageHash))
          .map((p) => [p.key, p.imageHash ?? null] as const),
      );
      const hashes = await mapLimit(products, 6, (p) =>
        known.get(p.key) ? Promise.resolve(known.get(p.key) ?? null) : imageHashFromUrl(p.imageUrl),
      );
      link.set(
        "products",
        products.map((p, i) => ({ ...p, imageHash: hashes[i] })),
      );
      if (link.kind === "collection") {
        link.title = await fetchSourceCollectionTitle(link.domain, link.handle, products[0]?.prefix ?? "").catch(
          () => link.title ?? "",
        );
      }
      link.fetchedAt = new Date();
      link.error = "";
    } catch (e) {
      link.error = e instanceof Error ? e.message : "Não foi possível ler o link.";
    }
  }
  await build.save();
  return build;
}

/* ------------------------------------------------------------------ */
/* Correspondência na loja principal                                   */
/* ------------------------------------------------------------------ */

type ProductNode = {
  id: string;
  title: string;
  handle: string;
  tags: string[];
  createdAt: string;
  featuredMedia?: { preview?: { image?: { url?: string } | null } | null } | null;
  variants?: { nodes: Array<{ price: string }> };
};

async function loadCandidates(gql: AdminGql, build: CollectionBuildDoc): Promise<ProductNode[]> {
  const since = new Date(build.createdAt as unknown as Date);
  since.setDate(since.getDate() - 10);
  const day = since.toISOString().slice(0, 10);
  const own = (build as { importCollectionTag?: string }).importCollectionTag;
  const query = `tag:'${build.tag}' OR created_at:>='${day}'${own && own !== build.tag ? ` OR tag:'${own}'` : ""}`;
  const out: ProductNode[] = [];
  let after: string | null = null;
  for (let i = 0; i < 3; i++) {
    const data: {
      products: { nodes: ProductNode[]; pageInfo: { hasNextPage: boolean; endCursor: string } };
    } = await gql(
      `query($q:String!,$after:String){ products(first:100, after:$after, query:$q, sortKey:CREATED_AT, reverse:true){
        nodes{ id title handle tags createdAt featuredMedia{ preview{ image{ url } } } variants(first:1){ nodes{ price } } }
        pageInfo{ hasNextPage endCursor } } }`,
      { q: query, after },
    );
    out.push(...data.products.nodes);
    if (!data.products.pageInfo.hasNextPage) break;
    after = data.products.pageInfo.endCursor;
  }
  return out;
}

export type BuildWarning = { kind: "cheapest"; positions: number[] } | { kind: "info"; text: string };

/** Liga os produtos de origem aos importados e calcula a ordem final. */
export async function matchBuild(buildId: string, workspaceId?: string) {
  const build = await loadBuild(buildId, workspaceId);
  const store = await loadStore(build.storeId);
  const gql = adminGqlFor(store);
  const nodes = await loadCandidates(gql, build);
  const imageUrl = (n: ProductNode) => n.featuredMedia?.preview?.image?.url ?? "";
  const hashes = await mapLimit(nodes, 8, (n) => imageHashFromUrl(imageUrl(n)));
  const candidates: MatchCandidate[] = nodes.map((n, i) => ({
    id: n.id,
    handle: n.handle,
    title: n.title,
    tags: n.tags,
    imageHash: hashes[i],
    price: Number(n.variants?.nodes[0]?.price ?? 0) || 0,
  }));

  // Assinaturas de imagem antigas ou em falta: recalcular antes de comparar.
  for (const l of build.sources) {
    const stale = (l.products ?? []).filter((p) => !isCurrentSignature(p.imageHash));
    if (!stale.length) continue;
    const fresh = await mapLimit(stale, 6, (p) => imageHashFromUrl(p.imageUrl ?? ""));
    stale.forEach((p, i) => (p.imageHash = fresh[i]));
  }
  build.markModified("sources");

  const links = build.sources.map((l) => ({
    kind: l.kind as "collection" | "product",
    products: (l.products ?? []).map((p) => ({
      key: p.key,
      sourceId: p.sourceId ?? "",
      handle: p.handle ?? "",
      title: p.title ?? "",
      imageUrl: p.imageUrl ?? "",
      price: p.price ?? 0,
      imageHash: p.imageHash ?? null,
    })),
  }));
  const allSources = links.flatMap((l) => l.products);
  const matches = matchSourceProducts(allSources, candidates);
  const { order } = buildFinalOrder(
    links,
    new Map([...matches].map(([k, m]) => [k, m.productId])),
  );

  const byId = new Map(nodes.map((n) => [n.id, n]));
  const sourceByProduct = new Map([...matches].map(([k, m]) => [m.productId, { key: k, method: m.method }]));
  const planIds = [...order];
  // Produtos que já têm a etiqueta mas não vêm de nenhum link ficam no fim.
  for (const n of nodes) {
    if (n.tags.includes(build.tag) && !planIds.includes(n.id)) planIds.push(n.id);
  }
  build.set(
    "matches",
    [...matches].map(([k, m]) => ({ sourceKey: k, productId: m.productId, method: m.method })),
  );
  build.set(
    "plan",
    planIds.map((id) => {
      const n = byId.get(id)!;
      const src = sourceByProduct.get(id);
      return {
        productId: id,
        jel: jelCodeFromTags(n.tags) ?? "",
        title: n.title,
        handle: n.handle,
        imageUrl: imageUrl(n),
        price: Number(n.variants?.nodes[0]?.price ?? 0) || 0,
        sourceKey: src?.key ?? "",
        method: src?.method ?? "tag",
      };
    }),
  );
  build.matchedAt = new Date();
  await build.save();
  return build;
}

export function buildWarnings(build: Pick<CollectionBuildDoc, "plan">): BuildWarning[] {
  const w = cheapestFirstWarning((build.plan ?? []).map((p) => p.price ?? 0));
  return w ? [{ kind: "cheapest", positions: w.misplacedPositions }] : [];
}

/* ------------------------------------------------------------------ */
/* Códigos JEL                                                         */
/* ------------------------------------------------------------------ */

export const jelCol = () => mongoose.connection.db!.collection("jel_codes");

export async function allocateJelCodes(count: number, meta: Json): Promise<{ codes: string[]; skippedStores: string[] }> {
  if (count <= 0) return { codes: [], skippedStores: [] };
  const stores = await loadAllShopifyStores();
  const gqls: Array<{ name: string; gql: AdminGql }> = [];
  const skippedStores: string[] = [];
  for (const s of stores) {
    const gql = adminGqlFor(s);
    try {
      await gql(`{ shop { id } }`);
      gqls.push({ name: s.name, gql });
    } catch {
      skippedStores.push(s.name);
    }
  }
  const last = await jelCol().find({}).sort({ number: -1 }).limit(1).toArray();
  const start = Math.max(JEL_FLOOR, Number(last[0]?.number ?? 0)) + 1;
  const isUsed = async (code: string) => {
    if (await jelCol().findOne({ code })) return true;
    for (const { gql } of gqls) {
      const d: { products: { nodes: unknown[] } } = await gql(
        `query($q:String!){ products(first:1, query:$q){ nodes{ id } } }`,
        { q: `tag:${code}` },
      );
      if (d.products.nodes.length) return true;
    }
    return false;
  };
  const codes = await nextFreeJelCode(start, count, isUsed);
  await jelCol().createIndex({ code: 1 }, { unique: true });
  await jelCol().insertMany(
    codes.map((code) => ({ code, number: parseJelCode(code), ...meta, createdAt: new Date() })),
  );
  return { codes, skippedStores };
}

/* ------------------------------------------------------------------ */
/* Aplicar na loja                                                     */
/* ------------------------------------------------------------------ */

export async function publicationIds(gql: AdminGql): Promise<string[]> {
  const d: { publications: { nodes: Array<{ id: string }> } } = await gql(
    `{ publications(first:30){ nodes{ id } } }`,
  );
  return d.publications.nodes.map((n) => n.id);
}

export async function publishEverywhere(gql: AdminGql, ids: string[], pubs: string[]) {
  const input = pubs.map((publicationId) => ({ publicationId }));
  for (let i = 0; i < ids.length; i += 20) {
    const chunk = ids.slice(i, i + 20);
    const body = chunk
      .map(
        (_, j) =>
          `p${j}: publishablePublish(id:$id${j}, input:$input){ userErrors{ message } }`,
      )
      .join("\n");
    const vars: Json = { input };
    chunk.forEach((id, j) => (vars[`id${j}`] = id));
    const decl = chunk.map((_, j) => `$id${j}:ID!`).join(",");
    await gql(`mutation(${decl},$input:[PublicationInput!]!){ ${body} }`, vars);
  }
}

export async function addTags(gql: AdminGql, items: Array<{ id: string; tags: string[] }>) {
  for (let i = 0; i < items.length; i += 40) {
    const chunk = items.slice(i, i + 40);
    const decl = chunk.map((_, j) => `$id${j}:ID!,$t${j}:[String!]!`).join(",");
    const body = chunk
      .map((_, j) => `a${j}: tagsAdd(id:$id${j}, tags:$t${j}){ userErrors{ message } }`)
      .join("\n");
    const vars: Json = {};
    chunk.forEach((it, j) => {
      vars[`id${j}`] = it.id;
      vars[`t${j}`] = it.tags;
    });
    const d = (await gql(`mutation(${decl}){ ${body} }`, vars)) as Record<
      string,
      { userErrors: Array<{ message: string }> }
    >;
    const err = Object.values(d).flatMap((r) => r.userErrors);
    if (err.length) throw new Error(userErrorsMessage(err) ?? "Erro nas etiquetas.");
  }
}

/** Garante a coleção inteligente (etiqueta = tag, ordem manual) e publica-a. */
export async function ensureSmartCollection(
  gql: AdminGql,
  /** `draft`: cria e ordena, mas não publica (coleções com aprovação). */
  opts: { existingId: string; tag: string; title: string; handle?: string; draft?: boolean },
): Promise<string> {
  let id = opts.existingId;
  if (id) {
    const d: { collection: { id: string } | null } = await gql(
      `query($id:ID!){ collection(id:$id){ id } }`,
      { id },
    );
    if (!d.collection) id = "";
  }
  if (!id) {
    // Procura uma coleção já criada com esta etiqueta como regra.
    let after: string | null = null;
    for (let i = 0; i < 6 && !id; i++) {
      const d: {
        collections: {
          nodes: Array<{ id: string; ruleSet: { rules: Array<{ column: string; condition: string }> } | null }>;
          pageInfo: { hasNextPage: boolean; endCursor: string };
        };
      } = await gql(
        `query($after:String){ collections(first:100, after:$after, query:"collection_type:smart"){ nodes{ id ruleSet{ rules{ column condition } } } pageInfo{ hasNextPage endCursor } } }`,
        { after },
      );
      const hit = d.collections.nodes.find(
        (c) =>
          c.ruleSet?.rules.length === 1 &&
          c.ruleSet.rules[0].column === "TAG" &&
          c.ruleSet.rules[0].condition.toLowerCase() === opts.tag.toLowerCase(),
      );
      if (hit) id = hit.id;
      if (!d.collections.pageInfo.hasNextPage) break;
      after = d.collections.pageInfo.endCursor;
    }
  }
  if (id) {
    const d: { collectionUpdate: { userErrors: Array<{ message: string }> } } = await gql(
      `mutation($input:CollectionInput!){ collectionUpdate(input:$input){ userErrors{ message } } }`,
      { input: { id, sortOrder: "MANUAL" } },
    );
    const err = userErrorsMessage(d.collectionUpdate.userErrors);
    if (err) throw new Error(err);
  } else {
    const input: Json = {
      title: opts.title,
      sortOrder: "MANUAL",
      ruleSet: {
        appliedDisjunctively: false,
        rules: [{ column: "TAG", relation: "EQUALS", condition: opts.tag }],
      },
    };
    if (opts.handle) input.handle = opts.handle;
    const d: {
      collectionCreate: { collection: { id: string } | null; userErrors: Array<{ message: string }> };
    } = await gql(
      `mutation($input:CollectionInput!){ collectionCreate(input:$input){ collection{ id } userErrors{ message } } }`,
      { input },
    );
    const err = userErrorsMessage(d.collectionCreate.userErrors);
    if (err || !d.collectionCreate.collection) throw new Error(err ?? "Não foi possível criar a coleção.");
    id = d.collectionCreate.collection.id;
  }
  if (!opts.draft) await publishEverywhere(gql, [id], await publicationIds(gql));
  return id;
}

/**
 * Ordena a coleção. Uma coleção inteligente demora uns segundos a incluir
 * produtos acabados de etiquetar: só move os que já lá estão e devolve
 * quantos ficaram por ordenar.
 */
export async function reorderCollection(gql: AdminGql, collectionId: string, ordered: string[]): Promise<number> {
  let members = new Set<string>();
  for (let attempt = 0; attempt < 4; attempt++) {
    members = new Set<string>();
    let after: string | null = null;
    for (let i = 0; i < 10; i++) {
      const d: {
        collection: { products: { nodes: Array<{ id: string }>; pageInfo: { hasNextPage: boolean; endCursor: string } } };
      } = await gql(
        `query($id:ID!,$after:String){ collection(id:$id){ products(first:250, after:$after){ nodes{ id } pageInfo{ hasNextPage endCursor } } } }`,
        { id: collectionId, after },
      );
      d.collection.products.nodes.forEach((n) => members.add(n.id));
      if (!d.collection.products.pageInfo.hasNextPage) break;
      after = d.collection.products.pageInfo.endCursor;
    }
    if (ordered.every((id) => members.has(id))) break;
    await new Promise((r) => setTimeout(r, 3000));
  }
  const present = ordered.filter((id) => members.has(id));
  const moves = present.map((id, i) => ({ id, newPosition: String(i) }));
  for (let i = 0; i < moves.length; i += 250) {
    const d: { collectionReorderProducts: { userErrors: Array<{ message: string }> } } = await gql(
      `mutation($id:ID!,$moves:[MoveInput!]!){ collectionReorderProducts(id:$id, moves:$moves){ userErrors{ message } } }`,
      { id: collectionId, moves: moves.slice(i, i + 250) },
    );
    const err = userErrorsMessage(d.collectionReorderProducts.userErrors);
    if (err) throw new Error(err);
  }
  return ordered.length - present.length;
}

/** Estes dois caminhos publicam logo: as coleções com aprovação só saem pelo sim final. */
const APPROVAL_ONLY = "Esta coleção só se publica no separador «Publicar», depois do sim final.";

export type ApplyResult = {
  tagged: number;
  newCodes: string[];
  collectionId: string;
  notYetOrdered: number;
  skippedStores: string[];
};

/** Etiqueta, código JEL, publicação, coleção inteligente e ordem na loja principal. */
export async function applyToMainStore(buildId: string, workspaceId?: string): Promise<ApplyResult> {
  const build = await loadBuild(buildId, workspaceId);
  if (build.approvalFlow) throw new Error(APPROVAL_ONLY);
  if (!build.plan.length) throw new Error("Ainda não há produtos correspondidos. Use primeiro «Procurar correspondências».");
  const store = await loadStore(build.storeId);
  const gql = adminGqlFor(store);

  const missing = build.plan.filter((p) => !p.jel);
  const { codes, skippedStores } = await allocateJelCodes(missing.length, {
    buildId: build._id,
    storeId: store._id,
  });
  missing.forEach((p, i) => (p.jel = codes[i]));

  await addTags(
    gql,
    build.plan.map((p) => ({ id: p.productId, tags: [build.tag, p.jel] })),
  );
  if (codes.length) {
    await jelCol().bulkWrite(
      missing.map((p) => ({
        updateOne: { filter: { code: p.jel }, update: { $set: { productId: p.productId } } },
      })),
    );
  }
  const pubs = await publicationIds(gql);
  await publishEverywhere(gql, build.plan.map((p) => p.productId), pubs);
  const collectionId = await ensureSmartCollection(gql, {
    existingId: build.collectionId,
    tag: build.tag,
    title: build.title,
  });
  build.collectionId = collectionId;
  const notYetOrdered = await reorderCollection(gql, collectionId, build.plan.map((p) => p.productId));
  build.appliedAt = new Date();
  build.markModified("plan");
  await build.save();
  return {
    tagged: build.plan.length,
    newCodes: codes,
    collectionId,
    notYetOrdered,
    skippedStores,
  };
}

/* ------------------------------------------------------------------ */
/* Outras lojas: tradução e cópia                                      */
/* ------------------------------------------------------------------ */

type FullProduct = {
  id: string;
  title: string;
  handle: string;
  descriptionHtml: string;
  productType: string;
  templateSuffix: string | null;
  tags: string[];
  seo: { title: string | null; description: string | null };
  options: Array<{ name: string; values: string[] }>;
  variants: {
    nodes: Array<{
      price: string;
      compareAtPrice: string | null;
      sku: string | null;
      inventoryPolicy: string;
      inventoryItem: { tracked: boolean; requiresShipping: boolean };
      selectedOptions: Array<{ name: string; value: string }>;
    }>;
  };
  media: { nodes: Array<{ image?: { url: string } | null }> };
};

async function loadFullProducts(gql: AdminGql, ids: string[]): Promise<FullProduct[]> {
  const out: FullProduct[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const d: { nodes: Array<FullProduct | null> } = await gql(
      `query($ids:[ID!]!){ nodes(ids:$ids){ ... on Product {
        id title handle descriptionHtml productType templateSuffix tags seo{ title description }
        options{ name values }
        variants(first:100){ nodes{ price compareAtPrice sku inventoryPolicy inventoryItem{ tracked requiresShipping } selectedOptions{ name value } } }
        media(first:30){ nodes{ ... on MediaImage { image{ url } } } } } } }`,
      { ids: ids.slice(i, i + 10) },
    );
    out.push(...(d.nodes.filter(Boolean) as FullProduct[]));
  }
  return out;
}

export async function findByJel(gql: AdminGql, codes: string[]): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  for (let i = 0; i < codes.length; i += 20) {
    const chunk = codes.slice(i, i + 20);
    const body = chunk
      .map((c, j) => `q${j}: products(first:1, query:"tag:${c}"){ nodes{ id } }`)
      .join("\n");
    const d = (await gql(`{ ${body} }`)) as Record<string, { nodes: Array<{ id: string }> }>;
    chunk.forEach((c, j) => {
      const id = d[`q${j}`]?.nodes[0]?.id;
      if (id) out[c] = id;
    });
  }
  return out;
}

export async function shopLocale(gql: AdminGql): Promise<{ locale: string; name: string; currency: string }> {
  try {
    const d: {
      shop: { name: string; currencyCode: string };
      shopLocales: Array<{ locale: string; primary: boolean }>;
    } = await gql(`{ shop{ name currencyCode } shopLocales{ locale primary } }`);
    return {
      locale: d.shopLocales.find((l) => l.primary)?.locale ?? "en",
      name: d.shop.name,
      currency: d.shop.currencyCode,
    };
  } catch (e) {
    // Sem o scope read_locales: tira a língua principal da página inicial da loja.
    const msg = e instanceof Error ? e.message : String(e);
    if (!/shopLocales|read_locales/i.test(msg)) throw e;
    const d: { shop: { name: string; currencyCode: string; primaryDomain: { url: string } } } = await gql(
      `{ shop{ name currencyCode primaryDomain{ url } } }`,
    );
    const locale = await storefrontLocale(d.shop.primaryDomain.url);
    if (!locale) {
      throw new Error(
        `${d.shop.name}: falta a permissão read_locales na app Shopify desta loja. ` +
          "Adicione-a em Dev Dashboard → Configuration → Admin API access scopes e reinstale a app na loja.",
      );
    }
    return { locale, name: d.shop.name, currency: d.shop.currencyCode };
  }
}

/** Língua principal da loja lida da página inicial (Shopify.locale ou <html lang>). */
async function storefrontLocale(url: string): Promise<string | null> {
  try {
    const res = await fetch(url, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(10_000) });
    if (!res.ok) return null;
    const html = (await res.text()).slice(0, 200_000);
    const m =
      html.match(/Shopify\.locale\s*=\s*["']([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?)["']/) ??
      html.match(/<html[^>]*\slang=["']([a-zA-Z]{2,3}(?:-[a-zA-Z0-9]{2,4})?)["']/i);
    return m ? m[1] : null;
  } catch {
    return null;
  }
}

export type ProductTranslation = {
  title: string;
  handle?: string;
  descriptionHtml: string;
  productType?: string;
  seoTitle?: string;
  seoDescription?: string;
  /** Mesma ordem e quantidade das opções e valores de origem. */
  options: Array<{ name: string; values: string[] }>;
};

export type TargetTranslation = {
  locale: string;
  collectionTitle: string;
  collectionHandle?: string;
  products: Record<string, ProductTranslation>;
};

/** Escolhe as lojas de destino e deixa-as à espera de tradução. */
export async function prepareTargets(buildId: string, storeIds: string[], workspaceId?: string) {
  const build = await loadBuild(buildId, workspaceId);
  if (!build.appliedAt) throw new Error("Aplique primeiro a coleção na loja principal.");
  for (const sid of storeIds) {
    if (String(build.storeId) === sid) continue;
    const existing = build.targets.find((t) => String(t.storeId) === sid);
    if (existing && existing.status !== "error" && existing.status !== "applied") continue;
    if (existing) {
      existing.status = "awaiting_translation";
      existing.lastError = "";
    } else {
      build.targets.push({ storeId: new mongoose.Types.ObjectId(sid), status: "awaiting_translation" });
    }
  }
  await build.save();
  return build;
}

export async function removeTarget(buildId: string, storeId: string, workspaceId?: string) {
  const build = await loadBuild(buildId, workspaceId);
  build.set(
    "targets",
    build.targets.filter((t) => String(t.storeId) !== storeId || t.status === "applied"),
  );
  await build.save();
}

/** O que falta traduzir, por montagem e loja (para o Claude). */
export async function pendingTranslations(tag?: string) {
  await connectToDatabase();
  const q: Json = { deletedAt: null, "targets.status": "awaiting_translation" };
  if (tag) q.tag = new RegExp(`^${tag.replace(/[^A-Za-z0-9_-]/g, "")}$`, "i");
  const builds = await CollectionBuild.find(q).limit(10);
  const out: Json[] = [];
  for (const build of builds) {
    const main = await loadStore(build.storeId);
    const mainGql = adminGqlFor(main);
    const mainInfo = await shopLocale(mainGql);
    const codes = build.plan.map((p) => p.jel).filter(Boolean);
    for (const t of build.targets.filter((x) => x.status === "awaiting_translation")) {
      const store = await loadStore(t.storeId);
      const gql = adminGqlFor(store);
      const info = await shopLocale(gql);
      const existing = await findByJel(gql, codes);
      const missingIds = build.plan.filter((p) => p.jel && !existing[p.jel]).map((p) => p.productId);
      const full = await loadFullProducts(mainGql, missingIds);
      const uk = info.currency === "GBP";
      out.push({
        build_id: String(build._id),
        tag: build.tag,
        store: store.shopDomain,
        store_name: info.name,
        from_locale: mainInfo.locale,
        to_locale: info.locale,
        collection_title: build.title,
        rules:
          "Traduzir títulos, descrições (manter o HTML), tipo de produto, SEO e nomes/valores das opções. " +
          "Adaptar o nome próprio ao mercado (ex. Chiara → Clara), mantendo o formato «Nome | Descrição». " +
          (uk ? "Tamanhos de letra no formato UK (ex. «UK 8 (S)»); usar a sugestão dada. " : "") +
          "Devolver as opções na mesma ordem e com o mesmo número de valores.",
        products: full.map((p) => ({
          jel: jelCodeFromTags(p.tags),
          title: p.title,
          handle: p.handle,
          descriptionHtml: p.descriptionHtml,
          productType: p.productType,
          seoTitle: p.seo.title,
          seoDescription: p.seo.description,
          options: p.options.map((o) => ({
            name: o.name,
            values: o.values,
            ...(uk && isSizeOptionName(o.name) ? { suggestion: o.values.map(toUkSize) } : {}),
          })),
        })),
      });
    }
  }
  return out;
}

export async function saveTranslation(
  buildId: string,
  storeDomain: string,
  translation: TargetTranslation,
) {
  const build = await loadBuild(buildId);
  const stores = (await Store.find({
    _id: { $in: build.targets.map((t) => t.storeId) },
  }).lean()) as StoreLean[];
  const store = stores.find((s) => (s.shopDomain ?? "").toLowerCase() === storeDomain.toLowerCase());
  if (!store) throw new Error("Essa loja não é destino desta montagem.");
  const target = build.targets.find((t) => String(t.storeId) === String(store._id))!;
  if (!translation?.collectionTitle?.trim()) throw new Error("Falta o título da coleção.");
  for (const [jel, p] of Object.entries(translation.products ?? {})) {
    if (!p.title?.trim() || !Array.isArray(p.options)) throw new Error(`Tradução incompleta em ${jel}.`);
  }
  target.translation = translation;
  target.status = "translated";
  target.lastError = "";
  build.markModified("targets");
  await build.save();
  return { build_id: String(build._id), store: store.shopDomain, status: target.status };
}

function todayKey() {
  return new Date().toISOString().slice(0, 10);
}

/**
 * Cria na loja de destino os produtos em falta (por lotes, para caber no
 * tempo de uma chamada), etiqueta os que já existem, cria a coleção
 * traduzida e aplica a mesma ordem. Repetir enquanto `more` for true.
 */
export async function applyTargetStep(
  buildId: string,
  storeId: string,
  workspaceId?: string,
  budgetMs = 40_000,
): Promise<{ more: boolean; created: number; status: string; error?: string }> {
  const started = Date.now();
  const build = await loadBuild(buildId, workspaceId);
  if (build.approvalFlow) throw new Error(APPROVAL_ONLY);
  const target = build.targets.find((t) => String(t.storeId) === storeId);
  if (!target) throw new Error("Loja não escolhida.");
  if (target.status === "awaiting_translation" || target.status === "pending") {
    throw new Error("A tradução desta loja ainda não chegou.");
  }
  const translation = target.translation as TargetTranslation | null;
  if (!translation) throw new Error("Sem tradução guardada.");
  const main = await loadStore(build.storeId);
  const store = await loadStore(target.storeId);
  const mainGql = adminGqlFor(main);
  const gql = adminGqlFor(store);
  target.status = "applying";
  let created = 0;

  try {
    const info = await shopLocale(gql);
    const rate =
      (main.currency ?? "EUR") === info.currency
        ? 1
        : (await convertToBaseCurrency(1, main.currency ?? "EUR", info.currency, todayKey())).fxRate;
    const pubs = await publicationIds(gql);
    const codes = build.plan.map((p) => p.jel).filter(Boolean);
    const ids: Record<string, string> = { ...(target.productIds ?? {}), ...(await findByJel(gql, codes)) };
    const missing = build.plan.filter((p) => p.jel && !ids[p.jel]);

    for (const item of missing) {
      if (Date.now() - started > budgetMs) break;
      const tr = translation.products?.[item.jel];
      if (!tr) throw new Error(`Falta a tradução de ${item.jel}.`);
      const [src] = await loadFullProducts(mainGql, [item.productId]);
      if (!src) throw new Error(`Produto ${item.jel} não encontrado na loja principal.`);
      const optionMap = src.options.map((o, i) => {
        const t = tr.options[i];
        const values = new Map(o.values.map((v, j) => [v, t?.values?.[j] ?? v]));
        return { name: t?.name ?? o.name, values };
      });
      const variants = src.variants.nodes.map((v) => {
        const priced = convertPrice(
          { price: Number(v.price), compareAt: v.compareAtPrice ? Number(v.compareAtPrice) : null },
          rate,
        );
        return {
          optionValues: v.selectedOptions.map((so) => {
            const idx = src.options.findIndex((o) => o.name === so.name);
            const m = optionMap[idx];
            return { optionName: m?.name ?? so.name, name: m?.values.get(so.value) ?? so.value };
          }),
          price: priced.price.toFixed(2),
          compareAtPrice: priced.compareAt != null ? priced.compareAt.toFixed(2) : null,
          sku: v.sku ?? undefined,
          inventoryPolicy: v.inventoryPolicy,
          inventoryItem: { tracked: v.inventoryItem.tracked, requiresShipping: v.inventoryItem.requiresShipping },
        };
      });
      const input: Json = {
        title: tr.title,
        descriptionHtml: tr.descriptionHtml,
        productType: tr.productType ?? src.productType,
        vendor: info.name,
        status: "ACTIVE",
        tags: Array.from(new Set([...src.tags, build.tag, item.jel])),
        templateSuffix: src.templateSuffix ?? undefined,
        seo: { title: tr.seoTitle ?? null, description: tr.seoDescription ?? null },
        productOptions: optionMap.map((o) => ({
          name: o.name,
          values: [...new Set(o.values.values())].map((name) => ({ name })),
        })),
        variants,
        files: src.media.nodes
          .filter((m) => m.image?.url)
          .map((m) => ({ originalSource: m.image!.url, contentType: "IMAGE", alt: tr.title })),
      };
      if (tr.handle) input.handle = tr.handle;
      const d: {
        productSet: { product: { id: string } | null; userErrors: Array<{ message: string }> };
      } = await gql(
        `mutation($input:ProductSetInput!){ productSet(synchronous:true, input:$input){ product{ id } userErrors{ message } } }`,
        { input },
      );
      const err = userErrorsMessage(d.productSet.userErrors);
      if (err || !d.productSet.product) throw new Error(`${item.jel}: ${err ?? "não foi criado"}`);
      ids[item.jel] = d.productSet.product.id;
      await publishEverywhere(gql, [d.productSet.product.id], pubs);
      created += 1;
      target.productIds = ids;
      build.markModified("targets");
      await build.save();
    }

    const stillMissing = build.plan.filter((p) => p.jel && !ids[p.jel]);
    if (stillMissing.length) {
      target.productIds = ids;
      build.markModified("targets");
      await build.save();
      return { more: true, created, status: target.status };
    }

    const ordered = build.plan.map((p) => ids[p.jel]).filter(Boolean);
    await addTags(gql, ordered.map((id) => ({ id, tags: [build.tag] })));
    await publishEverywhere(gql, ordered, pubs);
    target.collectionId = await ensureSmartCollection(gql, {
      existingId: target.collectionId ?? "",
      tag: build.tag,
      title: translation.collectionTitle,
      handle: translation.collectionHandle,
    });
    const notYet = await reorderCollection(gql, target.collectionId, ordered);
    target.productIds = ids;
    target.status = "applied";
    target.appliedAt = new Date();
    target.lastError = notYet ? `${notYet} produtos ainda não entraram na coleção; volte a aplicar daqui a 1 minuto para os ordenar.` : "";
    build.markModified("targets");
    await build.save();
    return { more: false, created, status: target.status };
  } catch (e) {
    target.status = "error";
    target.lastError = e instanceof Error ? e.message : "Erro ao aplicar.";
    build.markModified("targets");
    await build.save();
    return { more: false, created, status: "error", error: target.lastError };
  }
}
