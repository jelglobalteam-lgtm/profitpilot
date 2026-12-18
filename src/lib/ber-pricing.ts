import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { repriceVariants, unitMargin, type VariantPrice } from "@/lib/ber-pricing-core";
import { findLinks, indexEntry, type LinkMethod, type ProductIndexEntry } from "@/lib/product-link";
import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { mergePaidOrderFilter } from "@/lib/order-financial-status";
import type { PeriodInput } from "@/lib/period";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { storesWithEuTax } from "@/lib/store-eu-tax";
import { dateKeyInTimezone, normalizeStoreTimezone, orderDateMatchInTimezone, resolvePeriodForStore } from "@/lib/store-timezone";
import { Order } from "@/models/Order";
import { PriceChange } from "@/models/PriceChange";
import { ProductIndex } from "@/models/ProductIndex";
import { Store } from "@/models/Store";

type StoreUser = Pick<CurrentUser, "id" | "workspaceId" | "storeAccess">;

const MAX_GROUPS = 150;
const LIVE_CHUNK = 20;
/** Depois disto o índice é refeito ao abrir a página (produtos novos noutras lojas). */
export const INDEX_MAX_AGE_DAYS = 7;

async function loadStores(user: StoreUser) {
  await connectToDatabase();
  return Store.find({ ...activeStoreQueryForUser(user as CurrentUser), platform: "shopify", credentials: { $exists: true, $ne: null } })
    .select("name shopDomain credentials currency ianaTimezone analyticsSessionCountry")
    .sort({ createdAt: 1 })
    .lean();
}
type StoreRow = Awaited<ReturnType<typeof loadStores>>[number];

const shopHandle = (s: StoreRow) => (s.shopDomain ?? "").replace(/\.myshopify\.com$/, "");
const numericId = (gid: string) => gid.split("/").pop() ?? "";

async function inChunks<T, R>(items: T[], size: number, fn: (chunk: T[]) => Promise<R[]>): Promise<R[]> {
  const out: R[] = [];
  for (let i = 0; i < items.length; i += size) out.push(...(await fn(items.slice(i, i + size))));
  return out;
}

/* ------------------------------------------------------------------ */
/* Índice do catálogo                                                  */
/* ------------------------------------------------------------------ */

export type IndexStatus = { storeId: string; name: string; products: number; updatedAt: string | null };

async function indexStatus(stores: StoreRow[]): Promise<IndexStatus[]> {
  const rows = await ProductIndex.aggregate<{ _id: mongoose.Types.ObjectId; n: number; at: Date }>([
    { $match: { storeId: { $in: stores.map((s) => s._id) } } },
    { $group: { _id: "$storeId", n: { $sum: 1 }, at: { $min: "$updatedAt" } } },
  ]);
  const by = new Map(rows.map((r) => [String(r._id), r]));
  return stores.map((s) => {
    const r = by.get(String(s._id));
    return { storeId: String(s._id), name: s.name, products: r?.n ?? 0, updatedAt: r?.at?.toISOString() ?? null };
  });
}

/** Lê uma página do catálogo da loja para o índice. Repetir até `cursor` vir a null. */
export async function indexCatalogStep(
  user: StoreUser,
  input: { storeId: string; run: string; cursor: string | null },
): Promise<{ cursor: string | null; read: number }> {
  const store = (await loadStores(user)).find((s) => String(s._id) === input.storeId);
  if (!store) throw new Error("Loja não encontrada.");
  type Node = {
    id: string; title: string; tags: string[]; variantsCount: { count: number } | null;
    media: { nodes: { preview: { image: { url: string } | null } | null }[] };
    variants: { nodes: { sku: string | null }[] };
  };
  const data = await adminGqlFor(store)<{ products: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Node[] } }>(
    `query($after: String) { products(first: 200, after: $after, sortKey: ID) {
      pageInfo { hasNextPage endCursor }
      nodes { id title tags variantsCount { count } media(first: 3) { nodes { preview { image { url } } } } variants(first: 1) { nodes { sku } } } } }`,
    { after: input.cursor },
  );
  const entries = data.products.nodes.map((n) =>
    indexEntry(input.storeId, {
      id: n.id,
      title: n.title,
      tags: n.tags,
      imageUrls: n.media.nodes.map((m) => m.preview?.image?.url).filter((u): u is string => Boolean(u)),
      variants: n.variantsCount?.count ?? 0,
      sku: n.variants.nodes[0]?.sku ?? null,
    }),
  );
  if (entries.length) {
    await ProductIndex.bulkWrite(
      entries.map((e) => ({
        updateOne: {
          filter: { storeId: store._id, productId: e.productId },
          update: { $set: { title: e.title, jel: e.jel, imageKeys: e.imageKeys, variants: e.variants, sku: e.sku, imageUrl: e.imageUrl, run: input.run } },
          upsert: true,
        },
      })) as never,
      { ordered: false },
    );
  }
  const next = data.products.pageInfo.hasNextPage ? data.products.pageInfo.endCursor : null;
  if (!next) await ProductIndex.deleteMany({ storeId: store._id, run: { $ne: input.run } });
  return { cursor: next, read: entries.length };
}

/* ------------------------------------------------------------------ */
/* Tabela                                                              */
/* ------------------------------------------------------------------ */

export type PricingCell = {
  storeId: string;
  storeName: string;
  productId: string;
  title: string;
  adminUrl: string;
  currency: string;
  price: number;
  /** Preço mais alto, quando as variantes não têm todas o mesmo. */
  priceMax: number;
  compareAt: number | null;
  /** Custo mais alto entre as variantes vendidas (ou todas, se não houver vendas). */
  cost: number | null;
  costMin: number | null;
  euFee: number;
  units: number;
  active: boolean;
  /** Coleções em que está nos 3 primeiros lugares. */
  topIn: string[];
  link: LinkMethod | "vendido";
};
export type PricingGroup = { key: string; title: string; imageUrl: string | null; jel: string | null; units: number; cells: PricingCell[] };
export type PricingTable = {
  groups: PricingGroup[];
  truncated: number;
  stores: { id: string; name: string; currency: string; euFee: number }[];
  index: IndexStatus[];
  indexStale: boolean;
  periodLabel: string;
  readAt: string;
  errors: string[];
};

type Live = {
  id: string; title: string; status: string;
  featuredMedia: { preview: { image: { url: string } | null } | null } | null;
  variants: { nodes: { id: string; price: string; compareAtPrice: string | null; inventoryItem: { unitCost: { amount: string } | null } | null }[] };
  collections: { nodes: { title: string; products: { nodes: { id: string }[] } }[] };
};

async function readLive(gql: AdminGql, ids: string[]): Promise<Live[]> {
  return inChunks(ids, LIVE_CHUNK, async (chunk) => {
    const d = await gql<{ nodes: (Live | null)[] }>(
      `query($ids: [ID!]!) { nodes(ids: $ids) { ... on Product { id title status
        featuredMedia { preview { image { url } } }
        variants(first: 100) { nodes { id price compareAtPrice inventoryItem { unitCost { amount } } } }
        collections(first: 8) { nodes { title products(first: 3) { nodes { id } } } } } } }`,
      { ids: chunk },
    );
    return d.nodes.filter((n): n is Live => Boolean(n?.id));
  });
}

type Sold = { storeId: string; productId: string; title: string; units: number; variantIds: Set<string> };

async function soldProducts(stores: StoreRow[], periodInput?: PeriodInput) {
  const out: Sold[] = [];
  let label = "";
  for (const s of stores) {
    const tz = normalizeStoreTimezone(s.ianaTimezone);
    const period = resolvePeriodForStore(periodInput, tz);
    label ||= period.label;
    const orders = await Order.find(mergePaidOrderFilter({ storeId: s._id, ...orderDateMatchInTimezone(period, tz) }))
      .select("lineItems")
      .lean();
    const by = new Map<string, Sold>();
    for (const o of orders) {
      for (const li of o.lineItems ?? []) {
        if (!li.productId || !(li.quantity > 0)) continue;
        const cur = by.get(li.productId) ?? { storeId: String(s._id), productId: li.productId, title: li.title ?? "", units: 0, variantIds: new Set<string>() };
        cur.units += li.quantity;
        if (li.variantId) cur.variantIds.add(li.variantId);
        by.set(li.productId, cur);
      }
    }
    out.push(...by.values());
  }
  return { sold: out.sort((a, b) => b.units - a.units), label };
}

export async function loadPricingTable(
  user: StoreUser,
  opts: { period?: PeriodInput; storeId?: string | null },
): Promise<PricingTable> {
  const stores = await loadStores(user);
  const storeById = new Map(stores.map((s) => [String(s._id), s]));
  const [{ sold, label }, euTax, index] = await Promise.all([
    soldProducts(stores, opts.period),
    storesWithEuTax(stores),
    indexStatus(stores),
  ]);
  const soldByKey = new Map(sold.map((s) => [`${s.storeId}:${s.productId}`, s]));
  const feeFor = (id: string) =>
    euTax.get(id) ? euCustomsFeePerOrderEurForDay(dateKeyInTimezone(new Date(), "Europe/Lisbon")) : 0;

  const sources = opts.storeId ? sold.filter((s) => s.storeId === opts.storeId) : sold;
  const own = await ProductIndex.find({ productId: { $in: sources.map((s) => s.productId) } }).lean();
  const toEntry = (d: (typeof own)[number]): ProductIndexEntry => ({
    storeId: String(d.storeId), productId: d.productId, title: d.title ?? "", jel: d.jel ?? null,
    imageKeys: d.imageKeys ?? [], variants: d.variants ?? 0, sku: d.sku ?? null, imageUrl: d.imageUrl ?? null,
  });
  const ownBy = new Map(own.map((d) => [d.productId, toEntry(d)]));
  const list = [...ownBy.values()];
  const candidates = list.length
    ? (
        await ProductIndex.find({
          storeId: { $in: stores.map((s) => s._id) },
          $or: [
            { jel: { $in: list.map((e) => e.jel).filter(Boolean) as string[] } },
            { imageKeys: { $in: list.flatMap((e) => e.imageKeys) } },
            { title: { $in: list.map((e) => e.title) } },
            { sku: { $in: list.map((e) => e.sku).filter(Boolean) as string[] } },
          ],
        }).lean()
      ).map(toEntry)
    : [];

  type Draft = { key: string; title: string; jel: string | null; imageUrl: string | null; members: { storeId: string; productId: string; link: LinkMethod | "vendido" }[] };
  const used = new Set<string>();
  const drafts: Draft[] = [];
  for (const s of sources) {
    const key = `${s.storeId}:${s.productId}`;
    if (used.has(key)) continue;
    used.add(key);
    const entry = ownBy.get(s.productId);
    const members: Draft["members"] = [{ storeId: s.storeId, productId: s.productId, link: "vendido" }];
    if (entry) {
      for (const [storeId, l] of findLinks(entry, candidates)) {
        const k = `${storeId}:${l.entry.productId}`;
        if (used.has(k)) continue;
        used.add(k);
        members.push({ storeId, productId: l.entry.productId, link: l.method });
      }
    }
    drafts.push({ key, title: s.title, jel: entry?.jel ?? null, imageUrl: entry?.imageUrl ?? null, members });
  }
  const shown = drafts.slice(0, MAX_GROUPS);

  const idsByStore = new Map<string, string[]>();
  for (const d of shown) for (const m of d.members) idsByStore.set(m.storeId, [...(idsByStore.get(m.storeId) ?? []), m.productId]);
  const live = new Map<string, Live>();
  const errors: string[] = [];
  await Promise.all(
    [...idsByStore].map(async ([storeId, ids]) => {
      const store = storeById.get(storeId);
      if (!store) return;
      try {
        for (const p of await readLive(adminGqlFor(store), ids)) live.set(`${storeId}:${p.id}`, p);
      } catch (e) {
        errors.push(e instanceof Error ? e.message : `${store.name}: não foi possível ler os preços.`);
      }
    }),
  );

  const groups: PricingGroup[] = [];
  for (const d of shown) {
    const cells: PricingCell[] = [];
    let image = d.imageUrl;
    for (const m of d.members) {
      const p = live.get(`${m.storeId}:${m.productId}`);
      const store = storeById.get(m.storeId);
      if (!p || !store || !p.variants.nodes.length) continue;
      image ??= p.featuredMedia?.preview?.image?.url ?? null;
      const soldHere = soldByKey.get(`${m.storeId}:${m.productId}`);
      const soldVariants = p.variants.nodes.filter((v) => soldHere?.variantIds.has(v.id));
      const costsOf = (vs: typeof p.variants.nodes) =>
        vs.map((v) => Number(v.inventoryItem?.unitCost?.amount ?? 0)).filter((n) => n > 0);
      const costs = costsOf(soldVariants).length ? costsOf(soldVariants) : costsOf(p.variants.nodes);
      const prices = p.variants.nodes.map((v) => Number(v.price));
      const price = Math.min(...prices);
      const ref = p.variants.nodes.find((v) => Number(v.price) === price);
      cells.push({
        storeId: m.storeId,
        storeName: store.name,
        productId: m.productId,
        title: p.title,
        adminUrl: `https://admin.shopify.com/store/${shopHandle(store)}/products/${numericId(m.productId)}`,
        currency: (store.currency ?? "EUR").toUpperCase(),
        price,
        priceMax: Math.max(...prices),
        compareAt: ref?.compareAtPrice != null ? Number(ref.compareAtPrice) : null,
        cost: costs.length ? Math.max(...costs) : null,
        costMin: costs.length ? Math.min(...costs) : null,
        euFee: feeFor(m.storeId),
        units: soldHere?.units ?? 0,
        active: p.status === "ACTIVE",
        topIn: p.collections.nodes.filter((c) => c.products.nodes.some((x) => x.id === p.id)).map((c) => c.title),
        link: m.link,
      });
    }
    if (!cells.length) continue;
    groups.push({ key: d.key, title: d.title || cells[0].title, imageUrl: image, jel: d.jel, units: cells.reduce((s, c) => s + c.units, 0), cells });
  }

  const now = Date.now();
  return {
    groups,
    truncated: Math.max(0, drafts.length - shown.length),
    stores: stores.map((s) => ({ id: String(s._id), name: s.name, currency: (s.currency ?? "EUR").toUpperCase(), euFee: feeFor(String(s._id)) })),
    index,
    indexStale: index.some((i) => !i.updatedAt || now - Date.parse(i.updatedAt) > INDEX_MAX_AGE_DAYS * 86_400_000),
    periodLabel: label,
    readAt: new Date().toISOString(),
    errors,
  };
}

/* ------------------------------------------------------------------ */
/* Alterar preços                                                      */
/* ------------------------------------------------------------------ */

export type PriceChangeInput = { storeId: string; productId: string; price: number };
export type PriceChangeResult = { storeId: string; productId: string; ok: boolean; message: string };

async function readVariants(gql: AdminGql, productId: string) {
  const d = await gql<{
    product: { title: string; variants: { nodes: { id: string; price: string; compareAtPrice: string | null; inventoryItem: { unitCost: { amount: string } | null } | null }[] } } | null;
  }>(
    `query($id: ID!) { product(id: $id) { title variants(first: 250) { nodes { id price compareAtPrice inventoryItem { unitCost { amount } } } } } }`,
    { id: productId },
  );
  if (!d.product) throw new Error("O produto já não existe na loja.");
  return {
    title: d.product.title,
    cost: Math.max(0, ...d.product.variants.nodes.map((v) => Number(v.inventoryItem?.unitCost?.amount ?? 0))),
    variants: d.product.variants.nodes.map((v): VariantPrice => ({
      id: v.id,
      price: Number(v.price),
      compareAt: v.compareAtPrice != null ? Number(v.compareAtPrice) : null,
    })),
  };
}

async function writeVariants(gql: AdminGql, productId: string, variants: VariantPrice[]) {
  for (let i = 0; i < variants.length; i += 100) {
    const d = await gql<{ productVariantsBulkUpdate: { userErrors: { message: string }[] } }>(
      `mutation($id: ID!, $v: [ProductVariantsBulkInput!]!) { productVariantsBulkUpdate(productId: $id, variants: $v) { userErrors { field message } } }`,
      {
        id: productId,
        v: variants.slice(i, i + 100).map((x) => ({ id: x.id, price: x.price.toFixed(2), compareAtPrice: x.compareAt != null ? x.compareAt.toFixed(2) : null })),
      },
    );
    const err = userErrorsMessage(d.productVariantsBulkUpdate.userErrors);
    if (err) throw new Error(err);
  }
}

/** Aplica preços novos. Confirma na Shopify que o preço ficou e guarda os anteriores para repor. */
export async function applyPriceChanges(user: StoreUser, changes: PriceChangeInput[]): Promise<PriceChangeResult[]> {
  const stores = await loadStores(user);
  const euTax = await storesWithEuTax(stores);
  const out: PriceChangeResult[] = [];
  for (const c of changes) {
    const done = (ok: boolean, message: string) => out.push({ storeId: c.storeId, productId: c.productId, ok, message });
    const store = stores.find((s) => String(s._id) === c.storeId);
    if (!store) {
      done(false, "Sem acesso a esta loja.");
      continue;
    }
    try {
      const gql = adminGqlFor(store);
      const before = await readVariants(gql, c.productId);
      const euFee = euTax.get(c.storeId) ? euCustomsFeePerOrderEurForDay(dateKeyInTimezone(new Date(), "Europe/Lisbon")) : 0;
      if (before.cost > 0 && unitMargin(c.price, before.cost, euFee) <= 0) {
        done(false, "O preço não cobre o COG e a taxa UE. Não foi alterado.");
        continue;
      }
      const from = Math.min(...before.variants.map((v) => v.price));
      if (from === c.price) {
        done(true, "Já estava com este preço.");
        continue;
      }
      const next = repriceVariants(before.variants, c.price);
      await writeVariants(gql, c.productId, next);
      await PriceChange.create({
        workspaceId: user.workspaceId, storeId: store._id, productId: c.productId, title: before.title,
        currency: store.currency ?? "EUR", from, to: c.price, cost: before.cost || null, euFee,
        before: before.variants, changedBy: user.id,
      });
      const after = await readVariants(gql, c.productId);
      const confirmed = Math.min(...after.variants.map((v) => v.price)) === c.price;
      done(confirmed, confirmed ? "Preço alterado." : "A Shopify ainda não mostra o preço novo. Confirme no produto.");
    } catch (e) {
      done(false, e instanceof Error ? e.message : "Não foi possível alterar o preço.");
    }
  }
  return out;
}

export type PriceChangeView = {
  id: string; storeName: string; title: string; currency: string; from: number; to: number; at: string; reverted: boolean;
};

export async function listPriceChanges(user: StoreUser, limit = 30): Promise<PriceChangeView[]> {
  const stores = await loadStores(user);
  const names = new Map(stores.map((s) => [String(s._id), s.name]));
  const rows = await PriceChange.find({ workspaceId: user.workspaceId, storeId: { $in: stores.map((s) => s._id) } })
    .sort({ createdAt: -1 })
    .limit(limit)
    .select("-before")
    .lean();
  return rows.map((r) => ({
    id: String(r._id), storeName: names.get(String(r.storeId)) ?? "Loja", title: r.title ?? "", currency: r.currency ?? "EUR",
    from: r.from, to: r.to, at: new Date(r.createdAt).toISOString(), reverted: Boolean(r.revertedAt),
  }));
}

/** Repõe os preços e os preços de comparação que estavam antes da alteração. */
export async function revertPriceChange(user: StoreUser, id: string): Promise<{ ok: boolean; message: string }> {
  const stores = await loadStores(user);
  const row = await PriceChange.findOne({ _id: id, workspaceId: user.workspaceId });
  const store = stores.find((s) => String(s._id) === String(row?.storeId));
  if (!row || !store) return { ok: false, message: "Alteração não encontrada." };
  if (row.revertedAt) return { ok: false, message: "Esta alteração já foi reposta." };
  await writeVariants(adminGqlFor(store), row.productId, row.before.map((v) => ({ id: v.id, price: v.price, compareAt: v.compareAt ?? null })));
  row.revertedAt = new Date();
  await row.save();
  return { ok: true, message: "Preço anterior reposto." };
}
