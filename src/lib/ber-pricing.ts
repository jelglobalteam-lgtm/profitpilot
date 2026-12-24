import "server-only";
import type { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { buildStoreBerAnalysis } from "@/lib/ber-analysis";
import { eurToStore, refusePrice, reprice, type PricePoint, type StoreRates, type VariantPrice } from "@/lib/ber-pricing-core";
import { jelCodeFromTags } from "@/lib/collection-build/jel-codes";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { connectToDatabase } from "@/lib/db";
import { priceEuFeeEur } from "@/lib/eu-price-fee";
import type { PeriodInput } from "@/lib/period";
import { NON_ARCHIVED_STORE_FILTER, activeStoreQueryForUser } from "@/lib/store-scope";
import { PriceChange } from "@/models/PriceChange";
import { PriceHistory } from "@/models/PriceHistory";
import { Store } from "@/models/Store";

const MAX_PRODUCTS = 150;
const LIVE_CHUNK = 20;
const JEL_CHUNK = 25;
/** Coleções de campanha: não são uma prateleira da loja, por isso não contam para os 3 primeiros. */
const CAMPAIGN_COLLECTION = /^(10desconto|sconto|discount|korting|rabatt|sale)$/i;

const loadStores = (user: CurrentUser) => findStores(activeStoreQueryForUser(user));

async function findStores(query: Record<string, unknown>) {
  await connectToDatabase();
  return Store.find({ ...query, platform: "shopify", credentials: { $exists: true, $ne: null } })
    .select("name shopDomain credentials currency ianaTimezone analyticsSessionCountry")
    .sort({ createdAt: 1 })
    .lean();
}
type StoreRow = Awaited<ReturnType<typeof findStores>>[number];

const currencyOf = (s: StoreRow) => (s.currency ?? "EUR").toUpperCase();

/** Taxa UE de um pacote inteiro, na moeda da loja: é a que conta em cada unidade na regra de preço. */
const euFeeOf = async (store: StoreRow) => eurToStore(await priceEuFeeEur(store), currencyOf(store));

/* Tabela ------------------------------------------------------------ */

export type PricingCell = {
  storeId: string;
  storeName: string;
  productId: string;
  title: string;
  imageUrl: string | null;
  adminUrl: string;
  /** Página na loja; null se o produto não estiver publicado. */
  siteUrl: string | null;
  currency: string;
  /** Taxa UE de um pacote inteiro. O ROAS mínimo usa a repartida, em `rates.euFee`. */
  euFee: number;
  rates: StoreRates | null;
  /** Preços e custos diferentes que existem nas variantes. */
  points: PricePoint[];
  variants: number;
  variantsWithoutCost: number;
  units: number;
  active: boolean;
  /** Coleções em que está nos 3 primeiros lugares. */
  topIn: string[];
};
export type PricingRow = PricingCell & { jel: string | null; others: PricingCell[] };
export type PricingTable = {
  storeName: string;
  currency: string;
  /** Taxa UE de um pacote inteiro. */
  euFee: number;
  rates: StoreRates | null;
  rows: PricingRow[];
  /** Produtos vendidos que ficaram fora do limite, e os que já não existem na loja. */
  truncated: number;
  gone: number;
  periodLabel: string;
  readAt: string;
  errors: string[];
};

type Live = {
  id: string;
  title: string;
  status: string;
  onlineStoreUrl: string | null;
  tags: string[];
  variantsCount: { count: number } | null;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  variants: { nodes: { price: string; compareAtPrice: string | null; inventoryItem: { unitCost: { amount: string } | null } | null }[] };
  collections: { nodes: { title: string; products: { nodes: { id: string }[] } }[] };
};

const PRODUCT_FIELDS = `id title status onlineStoreUrl tags variantsCount { count }
  featuredMedia { preview { image { url } } }
  variants(first: 100) { nodes { price compareAtPrice inventoryItem { unitCost { amount } } } }
  collections(first: 10) { nodes { title products(first: 3) { nodes { id } } } }`;

const chunks = <T,>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, i) => items.slice(i * size, (i + 1) * size));

async function readLive(gql: AdminGql, ids: string[]): Promise<Map<string, Live>> {
  const out = new Map<string, Live>();
  for (const part of chunks(ids, LIVE_CHUNK)) {
    const d = await gql<{ nodes: (Live | null)[] }>(
      `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { ${PRODUCT_FIELDS} } } }`,
      { ids: part },
    );
    for (const n of d.nodes) if (n?.id) out.set(n.id, n);
  }
  return out;
}

/** O produto com cada código JEL nesta loja. Um código em dois produtos não identifica nenhum. */
async function readByJel(gql: AdminGql, codes: string[]): Promise<Map<string, Live>> {
  const found = new Map<string, Live | null>();
  for (const part of chunks(codes, JEL_CHUNK)) {
    const d = await gql<{ products: { nodes: Live[] } }>(
      `query($q: String!) { products(first: 50, query: $q) { nodes { ${PRODUCT_FIELDS} } } }`,
      { q: part.map((c) => `tag:${c}`).join(" OR ") },
    );
    for (const p of d.products.nodes) {
      const code = jelCodeFromTags(p.tags);
      if (code) found.set(code, found.has(code) ? null : p);
    }
  }
  return new Map([...found].filter((e): e is [string, Live] => e[1] != null));
}

function distinctPoints(variants: PricePoint[]): PricePoint[] {
  return [...new Map(variants.map((v) => [`${v.price}|${v.compareAt}|${v.cost}`, v])).values()];
}

const toPoint = (v: Live["variants"]["nodes"][number]): PricePoint => ({
  price: Number(v.price),
  compareAt: v.compareAtPrice != null ? Number(v.compareAtPrice) : null,
  cost: Number(v.inventoryItem?.unitCost?.amount ?? 0) || null,
});

/** `feeShare`: parte do pacote que coube em média a cada artigo (1 = encomendas de um só artigo). */
type Sold = { units: number; feeShare: number };
type StoreInfo = { store: StoreRow; sold: Map<string, Sold>; label: string; fullEuFee: number; rates: StoreRates | null };

/** Vendas do período e taxas da loja, pelas contas da Análise BER. */
async function storeInfo(user: Pick<CurrentUser, "workspaceId">, store: StoreRow, period?: PeriodInput): Promise<StoreInfo> {
  const id = String(store._id);
  const [inPeriod, month, fullEuFee] = await Promise.all([
    buildStoreBerAnalysis(user.workspaceId, id, period),
    // As percentagens saem sempre de 30 dias: num só dia variam demais.
    buildStoreBerAnalysis(user.workspaceId, id, { period: "30d" }),
    euFeeOf(store),
  ]);
  const t = month?.totals;
  const wholeFee = inPeriod?.totals.priceEuFee ?? 0;
  return {
    store,
    sold: new Map(
      (inPeriod?.rows ?? [])
        .filter((r) => r.key.startsWith("gid://shopify/Product/"))
        .map((r) => [r.key, { units: r.units, feeShare: wholeFee > 0 ? r.unitEuFee / wholeFee : 1 }]),
    ),
    label: inPeriod?.periodLabel ?? "",
    fullEuFee,
    rates:
      t && t.revenue > 0
        ? { feeRate: t.paymentFees / t.revenue, agencyRate: t.roasBreakEven != null && t.berReal ? t.roasBreakEven / t.berReal - 1 : 0 }
        : null,
  };
}

function cellOf({ store, sold, fullEuFee, rates }: StoreInfo, p: Live): PricingCell {
  const variants = p.variants.nodes.map(toPoint);
  return {
    storeId: String(store._id),
    storeName: store.name,
    productId: p.id,
    title: p.title,
    imageUrl: p.featuredMedia?.preview?.image?.url ?? null,
    adminUrl: `https://admin.shopify.com/store/${(store.shopDomain ?? "").replace(/\.myshopify\.com$/, "")}/products/${p.id.split("/").pop()}`,
    siteUrl: p.onlineStoreUrl,
    currency: currencyOf(store),
    euFee: fullEuFee,
    rates: rates && { ...rates, euFee: fullEuFee * (sold.get(p.id)?.feeShare ?? 1) },
    points: distinctPoints(variants),
    variants: p.variantsCount?.count ?? variants.length,
    variantsWithoutCost: variants.filter((v) => v.cost == null).length,
    units: sold.get(p.id)?.units ?? 0,
    active: p.status === "ACTIVE",
    topIn: p.collections.nodes
      .filter((c) => !CAMPAIGN_COLLECTION.test(c.title.trim()) && c.products.nodes.some((x) => x.id === p.id))
      .map((c) => c.title),
  };
}

/** Um produto, lido agora na Shopify, para o detalhe da Análise BER. */
export async function loadPricingProduct(user: CurrentUser, storeId: string, productId: string, period?: PeriodInput): Promise<PricingCell | null> {
  const store = (await loadStores(user)).find((s) => String(s._id) === storeId);
  if (!store) return null;
  const [info, live] = await Promise.all([storeInfo(user, store, period), readLive(adminGqlFor(store), [productId])]);
  const p = live.get(productId);
  return p?.variants.nodes.length ? cellOf(info, p) : null;
}

export async function loadPricingTable(
  user: CurrentUser,
  storeId: string,
  period?: PeriodInput,
): Promise<PricingTable | null> {
  const stores = await loadStores(user);
  const main = stores.find((s) => String(s._id) === storeId);
  if (!main) return null;

  const errors: string[] = [];
  const unread = (s: StoreRow, e: unknown) => {
    console.error("[preços] loja por ler", s.name, e);
    errors.push(`${s.name}: não foi possível ler os preços desta loja.`);
    return null;
  };
  const own = await storeInfo(user, main, period);
  const live = await readLive(adminGqlFor(main), [...own.sold.keys()].slice(0, MAX_PRODUCTS));

  const products = [...live.values()].filter((p) => p.variants.nodes.length > 0);
  const codes = [...new Set(products.map((p) => jelCodeFromTags(p.tags)).filter((c): c is string => c != null))];
  const linked = await Promise.all(
    stores
      .filter((s) => s !== main && codes.length > 0)
      .map(async (s) => {
        try {
          const [info, byCode] = await Promise.all([storeInfo(user, s, period), readByJel(adminGqlFor(s), codes)]);
          return { info, byCode };
        } catch (e) {
          return unread(s, e);
        }
      }),
  );

  const rows = products
    .map((p): PricingRow => {
      const jel = jelCodeFromTags(p.tags);
      const others = linked.flatMap((l) => {
        const hit = jel && l ? l.byCode.get(jel) : undefined;
        return l && hit?.variants.nodes.length ? [cellOf(l.info, hit)] : [];
      });
      return { ...cellOf(own, p), jel, others };
    })
    .sort((a, b) => b.units - a.units);

  return {
    storeName: main.name,
    currency: currencyOf(main),
    euFee: own.fullEuFee,
    rates: own.rates,
    rows,
    truncated: Math.max(0, own.sold.size - MAX_PRODUCTS),
    gone: Math.min(own.sold.size, MAX_PRODUCTS) - products.length,
    periodLabel: own.label,
    readAt: new Date().toISOString(),
    errors,
  };
}

/** Produtos vendidos no período em todas as lojas do espaço, com preços e custos lidos agora. Para o aviso no grupo. */
export async function loadSoldCells(workspaceId: string, period: PeriodInput): Promise<{ cells: PricingCell[]; failed: number }> {
  const stores = await findStores({ workspaceId, deletedAt: null, ...NON_ARCHIVED_STORE_FILTER });
  const read = await Promise.allSettled(
    stores.map(async (s) => {
      const info = await storeInfo({ workspaceId }, s, period);
      const ids = [...info.sold.keys()].slice(0, MAX_PRODUCTS);
      if (!ids.length) return [];
      const live = await readLive(adminGqlFor(s), ids);
      return [...live.values()].filter((p) => p.variants.nodes.length > 0).map((p) => cellOf(info, p));
    }),
  );
  for (const r of read) if (r.status === "rejected") console.error("[aviso BER] loja por ler", r.reason);
  return { cells: read.flatMap((r) => (r.status === "fulfilled" ? r.value : [])), failed: read.filter((r) => r.status === "rejected").length };
}

/* Alterar preços ---------------------------------------------------- */

/** `expected` é o preço que a pessoa viu: se entretanto mudou na loja, não se mexe. */
export type PriceChangeInput = { storeId: string; productId: string; price: number; expected: number };
export type PriceChangeResult = { storeId: string; productId: string; ok: boolean; message: string };

type FullVariant = VariantPrice & { cost: number | null };
const lowest = (vs: { price: number }[]) => Math.min(...vs.map((v) => v.price));

async function readVariants(gql: AdminGql, productId: string): Promise<{ title: string; variants: FullVariant[] }> {
  const variants: FullVariant[] = [];
  let title = "";
  let after: string | null = null;
  do {
    type Page = {
      product: {
        title: string;
        variants: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ({ id: string } & Live["variants"]["nodes"][number])[] };
      } | null;
    };
    const d: Page = await gql<Page>(
      `query($id: ID!, $after: String) { product(id: $id) { title variants(first: 250, after: $after) { pageInfo { hasNextPage endCursor }
        nodes { id price compareAtPrice inventoryItem { unitCost { amount } } } } } }`,
      { id: productId, after },
    );
    if (!d.product) throw new Error("O produto já não existe na loja.");
    title = d.product.title;
    variants.push(...d.product.variants.nodes.map((v) => ({ id: v.id, ...toPoint(v) })));
    after = d.product.variants.pageInfo.hasNextPage ? d.product.variants.pageInfo.endCursor : null;
  } while (after);
  if (!variants.length) throw new Error("O produto não tem variantes.");
  return { title, variants };
}

/** A Shopify recusou o pedido: nada mudou no grupo de variantes que falhou. */
class PriceRefused extends Error {}

async function writeVariants(gql: AdminGql, productId: string, variants: VariantPrice[]) {
  for (const part of chunks(variants, 100)) {
    const d = await gql<{ productVariantsBulkUpdate: { userErrors: { message: string }[] } }>(
      `mutation($id: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $id, variants: $v) { userErrors { field message } } }`,
      {
        id: productId,
        // O preço de comparação não vai no pedido: a Shopify deixa-o como está.
        v: part.map((x) => ({ id: x.id, price: x.price.toFixed(2) })),
      },
    );
    const err = userErrorsMessage(d.productVariantsBulkUpdate.userErrors);
    if (err) throw new PriceRefused(err);
  }
}

/** A Análise BER lê o preço de hoje daqui: sem isto mostrava o antigo até à sincronização seguinte. */
async function recordPrices(store: StoreRow, productId: string, variants: VariantPrice[]) {
  const at = new Date();
  const ids = variants.map((v) => v.id);
  await PriceHistory.updateMany({ storeId: store._id, variantId: { $in: ids }, effectiveTo: null }, { $set: { effectiveTo: at } });
  await PriceHistory.insertMany(
    variants.map((v) => ({ storeId: store._id, variantId: v.id, productId, price: v.price, source: "shopify", effectiveFrom: at, effectiveTo: null })),
  );
}

/** Outra pessoa está a mudar este produto agora. Passados dois minutos, o pedido dela já terminou ou caiu. */
const changingNow = (storeId: Types.ObjectId, productId: string, except?: Types.ObjectId) =>
  PriceChange.exists({
    storeId,
    productId,
    pending: true,
    createdAt: { $gt: new Date(Date.now() - 2 * 60_000) },
    ...(except ? { _id: { $ne: except } } : {}),
  });
const BUSY = "Outra pessoa está a mudar o preço deste produto. Tente daqui a pouco.";

const samePrices = (a: VariantPrice[], b: VariantPrice[]) => {
  const by = new Map(b.map((v) => [v.id, v]));
  return a.every((v) => by.get(v.id)?.price === v.price);
};

async function applyOne(user: CurrentUser, store: StoreRow, c: PriceChangeInput): Promise<[boolean, string]> {
  const gql = adminGqlFor(store);
  const before = await readVariants(gql, c.productId);
  const from = lowest(before.variants);
  if (from !== c.expected) return [false, "O preço mudou na loja entretanto. Leia de novo antes de alterar."];
  if (from === c.price) return [true, "Já estava com este preço."];
  const euFee = await euFeeOf(store);
  const refused = refusePrice(before.variants, c.price, euFee);
  if (refused) return [false, refused];

  const next = reprice(before.variants, c.price);
  // Os preços antigos guardam-se antes de mexer, para se poderem sempre repor.
  const row = await PriceChange.create({
    workspaceId: user.workspaceId,
    storeId: store._id,
    productId: c.productId,
    title: before.title,
    currency: currencyOf(store),
    from,
    to: c.price,
    cost: Math.max(0, ...before.variants.map((v) => v.cost ?? 0)) || null,
    euFee,
    before: before.variants.map(({ id, price, compareAt }) => ({ id, price, compareAt })),
    changedBy: user.id,
    pending: true,
  });
  if (await changingNow(store._id, c.productId, row._id)) {
    await PriceChange.deleteOne({ _id: row._id });
    return [false, BUSY];
  }
  const finish = () => PriceChange.updateOne({ _id: row._id }, { $set: { pending: false } });
  try {
    await writeVariants(gql, c.productId, next);
  } catch (e) {
    const now = await readVariants(gql, c.productId).catch(() => null);
    // Só uma recusa clara apaga o registo: um pedido que caiu pode ainda chegar à loja.
    if (e instanceof PriceRefused && now && samePrices(before.variants, now.variants)) {
      await PriceChange.deleteOne({ _id: row._id });
      throw e;
    }
    await finish();
    return [false, "A alteração pode ter ficado a meio. Use «Repor preço anterior» nas últimas alterações."];
  }
  const after = await readVariants(gql, c.productId).catch(() => null);
  await finish();
  if (!after || !samePrices(next, after.variants)) return [false, "O preço foi enviado, mas a Shopify ainda não o confirmou. Veja no produto."];
  await recordPrices(store, c.productId, next).catch((e) => console.error("[preços] histórico por gravar", e));
  return [true, "Preço alterado e confirmado na loja."];
}

export async function applyPriceChanges(user: CurrentUser, changes: PriceChangeInput[]): Promise<PriceChangeResult[]> {
  const stores = await loadStores(user);
  const out: PriceChangeResult[] = [];
  for (const c of changes) {
    const store = stores.find((s) => String(s._id) === c.storeId);
    let result: [boolean, string];
    try {
      result = store ? await applyOne(user, store, c) : [false, "Sem acesso a esta loja."];
    } catch (e) {
      result = [false, e instanceof Error ? e.message : "Não foi possível alterar o preço."];
    }
    out.push({ storeId: c.storeId, productId: c.productId, ok: result[0], message: result[1] });
  }
  return out;
}

export type PriceChangeView = {
  id: string;
  storeName: string;
  title: string;
  currency: string;
  from: number;
  to: number;
  at: string;
  reverted: boolean;
};

export async function listPriceChanges(user: CurrentUser, limit = 500): Promise<PriceChangeView[]> {
  const stores = await loadStores(user);
  const names = new Map(stores.map((s) => [String(s._id), s.name]));
  const rows = await PriceChange.find({ workspaceId: user.workspaceId, storeId: { $in: stores.map((s) => s._id) } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .select("-before")
    .lean();
  return rows.map((r) => ({
    id: String(r._id),
    storeName: names.get(String(r.storeId)) ?? "Loja",
    title: r.title ?? "",
    currency: r.currency ?? "EUR",
    from: r.from,
    to: r.to,
    at: new Date(r.createdAt).toISOString(),
    reverted: Boolean(r.revertedAt),
  }));
}

/** Repõe os preços de antes, se ninguém os mudou depois. */
export async function revertPriceChange(user: CurrentUser, id: string): Promise<{ ok: boolean; message: string }> {
  const stores = await loadStores(user);
  const row = await PriceChange.findOne({ _id: id, workspaceId: user.workspaceId });
  const store = stores.find((s) => String(s._id) === String(row?.storeId));
  if (!row || !store) return { ok: false, message: "Alteração não encontrada." };
  if (row.revertedAt) return { ok: false, message: "Esta alteração já foi reposta." };
  if (await changingNow(row.storeId, row.productId)) return { ok: false, message: BUSY };
  const newer = await PriceChange.exists({
    storeId: row.storeId,
    productId: row.productId,
    revertedAt: null,
    _id: { $gt: row._id },
  });
  if (newer) return { ok: false, message: "Há uma alteração mais recente neste produto. Reponha essa primeiro." };

  const gql = adminGqlFor(store);
  const now = await readVariants(gql, row.productId);
  const old = row.before.map((v): VariantPrice => ({ id: v.id, price: v.price, compareAt: v.compareAt ?? null }));
  const applied = new Map(reprice(old, row.to).map((v) => [v.id, v.price]));
  const oldPrice = new Map(old.map((v) => [v.id, v.price]));
  const touched = now.variants.some((v) => v.price !== applied.get(v.id) && v.price !== oldPrice.get(v.id));
  if (touched) return { ok: false, message: "O preço foi mudado na Shopify depois desta alteração. Reponha-o no produto." };
  const exists = new Set(now.variants.map((v) => v.id));
  const back = old.filter((v) => exists.has(v.id));
  await writeVariants(gql, row.productId, back);
  row.revertedAt = new Date();
  await row.save();
  await recordPrices(store, row.productId, back).catch((e) => console.error("[preços] histórico por gravar", e));
  return { ok: true, message: "Preço anterior reposto." };
}
