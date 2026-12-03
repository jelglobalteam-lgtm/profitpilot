import "server-only";

import { connectToDatabase } from "@/lib/db";
import { canAccessStore } from "@/lib/store-access";
import type { CurrentUser } from "@/lib/auth";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { buildWarnings } from "@/lib/collection-build/service";

export type BuildListRow = {
  id: string;
  tag: string;
  title: string;
  storeId: string;
  storeName: string;
  productCount: number;
  chosen: number;
  applied: boolean;
  targets: Array<{ storeId: string; storeName: string; status: string }>;
  updatedAt: string;
};

export async function listBuilds(user: CurrentUser): Promise<BuildListRow[]> {
  await connectToDatabase();
  const builds = await CollectionBuild.find({ workspaceId: user.workspaceId, deletedAt: null })
    .sort({ updatedAt: -1 })
    .limit(200)
    .lean();
  const visible = builds.filter((b) => canAccessStore(user.storeAccess, String(b.storeId)));
  const storeIds = new Set<string>();
  visible.forEach((b) => {
    storeIds.add(String(b.storeId));
    b.targets.forEach((t) => storeIds.add(String(t.storeId)));
  });
  const stores = await Store.find({ _id: { $in: [...storeIds] } }).select("name").lean();
  const name = new Map(stores.map((s) => [String(s._id), s.name]));
  const chosen = await CollectionBuildAsset.aggregate<{ _id: unknown; n: number }>([
    { $match: { buildId: { $in: visible.map((b) => b._id) }, kind: "creative", state: "chosen", deletedAt: null } },
    { $group: { _id: "$buildId", n: { $sum: 1 } } },
  ]);
  const chosenBy = new Map(chosen.map((c) => [String(c._id), c.n]));
  return visible.map((b) => ({
    id: String(b._id),
    tag: b.tag,
    title: b.title,
    storeId: String(b.storeId),
    storeName: name.get(String(b.storeId)) ?? "",
    productCount: b.plan.length,
    chosen: chosenBy.get(String(b._id)) ?? 0,
    applied: Boolean(b.appliedAt),
    targets: b.targets.map((t) => ({
      storeId: String(t.storeId),
      storeName: name.get(String(t.storeId)) ?? "",
      status: t.status,
    })),
    updatedAt: new Date(b.updatedAt as unknown as Date).toISOString(),
  }));
}

export type BuildView = {
  id: string;
  tag: string;
  title: string;
  notes: string;
  storeId: string;
  storeName: string;
  storeDomain: string;
  matchedAt: string | null;
  appliedAt: string | null;
  sources: Array<{
    id: string;
    url: string;
    kind: "collection" | "product";
    domain: string;
    handle: string;
    error: string;
    fetchedAt: string | null;
    products: Array<{ key: string; title: string; imageUrl: string; price: number; matchedTo: string | null }>;
  }>;
  plan: Array<{
    productId: string;
    jel: string;
    title: string;
    handle: string;
    imageUrl: string;
    price: number;
    method: string;
    sourceKey: string;
  }>;
  warnings: ReturnType<typeof buildWarnings>;
  targets: Array<{ storeId: string; storeName: string; status: string; lastError: string; appliedAt: string | null }>;
  otherStores: Array<{ id: string; name: string }>;
  assets: Array<{
    id: string;
    kind: "creative" | "reference";
    state: "candidate" | "chosen" | "discarded";
    bestSeller: boolean;
    note: string;
    originalName: string;
    size: number;
    width: number;
    height: number;
  }>;
};

export async function getBuildView(user: CurrentUser, id: string): Promise<BuildView | null> {
  await connectToDatabase();
  const b = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null }).lean();
  if (!b || !canAccessStore(user.storeAccess, String(b.storeId))) return null;
  const stores = await Store.find({ workspaceId: user.workspaceId, deletedAt: null, platform: "shopify", status: { $ne: "archived" } })
    .select("name shopDomain status")
    .sort({ name: 1 })
    .lean();
  const name = new Map(stores.map((s) => [String(s._id), s.name]));
  const main = stores.find((s) => String(s._id) === String(b.storeId));
  const matchBy = new Map(b.matches.map((m) => [m.sourceKey, m.productId]));
  const assets = await CollectionBuildAsset.find({ buildId: b._id, deletedAt: null })
    .sort({ position: 1, createdAt: 1 })
    .lean();
  return {
    id: String(b._id),
    tag: b.tag,
    title: b.title,
    notes: b.notes ?? "",
    storeId: String(b.storeId),
    storeName: main?.name ?? "",
    storeDomain: main?.shopDomain ?? "",
    matchedAt: b.matchedAt ? new Date(b.matchedAt).toISOString() : null,
    appliedAt: b.appliedAt ? new Date(b.appliedAt).toISOString() : null,
    sources: b.sources.map((s) => ({
      id: String(s._id),
      url: s.url,
      kind: s.kind as "collection" | "product",
      domain: s.domain,
      handle: s.handle,
      error: s.error ?? "",
      fetchedAt: s.fetchedAt ? new Date(s.fetchedAt).toISOString() : null,
      products: (s.products ?? []).map((p) => ({
        key: p.key,
        title: p.title ?? "",
        imageUrl: p.imageUrl ?? "",
        price: p.price ?? 0,
        matchedTo: matchBy.get(p.key) ?? null,
      })),
    })),
    plan: b.plan.map((p) => ({
      productId: p.productId,
      jel: p.jel ?? "",
      title: p.title ?? "",
      handle: p.handle ?? "",
      imageUrl: p.imageUrl ?? "",
      price: p.price ?? 0,
      method: p.method ?? "",
      sourceKey: p.sourceKey ?? "",
    })),
    warnings: buildWarnings(b),
    targets: b.targets.map((t) => ({
      storeId: String(t.storeId),
      storeName: name.get(String(t.storeId)) ?? "",
      status: t.status,
      lastError: t.lastError ?? "",
      appliedAt: t.appliedAt ? new Date(t.appliedAt).toISOString() : null,
    })),
    otherStores: stores
      .filter((s) => String(s._id) !== String(b.storeId) && canAccessStore(user.storeAccess, String(s._id)))
      .map((s) => ({ id: String(s._id), name: s.name })),
    assets: assets.map((a) => ({
      id: String(a._id),
      kind: a.kind as "creative" | "reference",
      state: a.state as "candidate" | "chosen" | "discarded",
      bestSeller: Boolean(a.bestSeller),
      note: a.note ?? "",
      originalName: a.originalName ?? "",
      size: a.size ?? 0,
      width: a.width ?? 0,
      height: a.height ?? 0,
    })),
  };
}
