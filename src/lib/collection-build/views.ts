import "server-only";
import mongoose from "mongoose";

import { connectToDatabase } from "@/lib/db";
import { canAccessStore } from "@/lib/store-access";
import type { CurrentUser } from "@/lib/auth";
import { Store } from "@/models/Store";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { buildWarnings } from "@/lib/collection-build/service";
import { fileVersion, publishedLast } from "@/lib/collection-build/creatives";
import type { ImportPlan, ImportReport } from "@/lib/collection-build/import-checks";

export type BuildListRow = {
  id: string;
  tag: string;
  title: string;
  storeId: string;
  storeName: string;
  productCount: number;
  sourceCount: number;
  chosen: number;
  /** Criativos carregados (sem os descartados). */
  creatives: number;
  /** Criativos por avaliar (nem escolhidos nem descartados). */
  candidates: number;
  /** Até 3 criativos para a capa da pasta: escolhidos primeiro. */
  thumbs: Array<{ id: string; version: string; url: string }>;
  applied: boolean;
  creativesOkAt: string | null;
  publishedAt: string | null;
  targets: Array<{ storeId: string; storeName: string; status: string }>;
  updatedAt: string;
};

type ListedBuild = Pick<CollectionBuildDoc, "_id" | "tag" | "title" | "storeId" | "appliedAt" | "creativesOkAt" | "publishedAt" | "updatedAt"> & {
  targets?: Pick<CollectionBuildDoc["targets"][number], "storeId" | "status">[];
  planCount: number;
  sourceCount: number;
};

export async function listBuilds(user: CurrentUser): Promise<BuildListRow[]> {
  await connectToDatabase();
  // Só o que a lista mostra: as fontes e os produtos importados de cada coleção pesam centenas de KB e aqui só se contam.
  const count = (field: string) => ({ $size: { $cond: [{ $isArray: field }, field, []] } });
  const builds = await CollectionBuild.aggregate<ListedBuild>([
    { $match: { workspaceId: new mongoose.Types.ObjectId(user.workspaceId), deletedAt: null } },
    { $sort: { updatedAt: -1 } },
    { $limit: 200 },
    {
      $project: {
        tag: 1, title: 1, storeId: 1, appliedAt: 1, creativesOkAt: 1, publishedAt: 1, updatedAt: 1,
        "targets.storeId": 1, "targets.status": 1,
        planCount: count("$plan"),
        sourceCount: count("$sources"),
      },
    },
  ]);
  const visible = builds.filter((b) => canAccessStore(user.storeAccess, String(b.storeId)));
  const storeIds = new Set<string>();
  visible.forEach((b) => {
    storeIds.add(String(b.storeId));
    (b.targets ?? []).forEach((t) => storeIds.add(String(t.storeId)));
  });
  const [stores, assets] = await Promise.all([
    Store.find({ _id: { $in: [...storeIds] } }).select("name").lean(),
    CollectionBuildAsset.find({
      buildId: { $in: visible.map((b) => b._id) },
      kind: "creative",
      state: { $ne: "discarded" },
      deletedAt: null,
    })
      .select("buildId state bestSeller winningHunter fileId url")
      .sort({ position: 1, createdAt: 1 })
      .lean(),
  ]);
  const name = new Map(stores.map((s) => [String(s._id), s.name]));
  const byBuild = new Map<string, { chosen: number; total: number; chosenThumbs: BuildListRow["thumbs"]; otherThumbs: BuildListRow["thumbs"] }>();
  // Miniaturas da pasta: best seller + WinningHunter à frente, depois WinningHunter e best seller.
  const rank = (a: { bestSeller?: boolean | null; winningHunter?: boolean | null }) =>
    a.bestSeller && a.winningHunter ? 0 : a.winningHunter ? 1 : a.bestSeller ? 2 : 3;
  assets.sort((x, y) => rank(x) - rank(y));
  for (const a of assets) {
    const key = String(a.buildId);
    const e = byBuild.get(key) ?? { chosen: 0, total: 0, chosenThumbs: [], otherThumbs: [] };
    e.total += 1;
    const thumb = { id: String(a._id), version: fileVersion(a.fileId), url: a.url ?? "" };
    if (a.state === "chosen") {
      e.chosen += 1;
      e.chosenThumbs.push(thumb);
    } else e.otherThumbs.push(thumb);
    byBuild.set(key, e);
  }
  // As publicadas em último lugar (pedido do Emanuel).
  return publishedLast(visible, (b) => !!b.publishedAt).map((b) => {
    const a = byBuild.get(String(b._id));
    return {
    id: String(b._id),
    tag: b.tag,
    title: b.title,
    storeId: String(b.storeId),
    storeName: name.get(String(b.storeId)) ?? "",
    productCount: b.planCount,
    sourceCount: b.sourceCount,
    chosen: a?.chosen ?? 0,
    creatives: a?.total ?? 0,
    candidates: a ? a.total - a.chosen : 0,
    thumbs: a ? [...a.chosenThumbs, ...a.otherThumbs].slice(0, 3) : [],
    applied: Boolean(b.appliedAt),
    creativesOkAt: b.creativesOkAt ? new Date(b.creativesOkAt).toISOString() : null,
    publishedAt: b.publishedAt ? new Date(b.publishedAt).toISOString() : null,
    targets: (b.targets ?? []).map((t) => ({
      storeId: String(t.storeId),
      storeName: name.get(String(t.storeId)) ?? "",
      status: t.status,
    })),
    updatedAt: new Date(b.updatedAt as unknown as Date).toISOString(),
    };
  });
}

export type BuildView = {
  id: string;
  tag: string;
  /** Etiqueta extra dos produtos importados (opcional). */
  productTag: string;
  /** Já há produtos importados: a etiqueta da coleção não pode mudar. */
  tagLocked: boolean;
  title: string;
  notes: string;
  storeId: string;
  storeName: string;
  storeDomain: string;
  matchedAt: string | null;
  appliedAt: string | null;
  creativesOkAt: string | null;
  publishedAt: string | null;
  importInfo: {
    storeIds: string[];
    chosen: boolean;
    ownCollectionUrl: string;
    collectionTag: string;
    collectionTitle: string;
    importedAt: string | null;
    /** Product page por loja (ID → sufixo, "" = Default product). */
    templates: Record<string, string>;
    /** Pedido que deu origem à pasta (link no grupo «Chefe JEL» do WhatsApp). */
    origin: { kind: string; at: string; sender: string; text: string } | null;
    /** Importação a correr no servidor (sem o navegador). */
    run: { running: boolean; message: string; done: number; total: number } | null;
    /** Resumo do que vai ser feito e se já foi confirmado. */
    plan: ImportPlan | null;
    confirmedAt: string | null;
    /** Relatório das alterações e da verificação contra as regras. */
    report: ImportReport | null;
    /** Validação do Emanuel. */
    review: { status: "ok" | "changes"; note: string; at: string } | null;
    /** Coleção criada pela importação, por loja. */
    collectionUrls: Array<{ storeId: string; storeName: string; url: string }>;
    items: Array<{
      sourceKey: string;
      title: string;
      imageUrl: string;
      status: string;
      error: string;
      existing: boolean;
      jel: string;
      /** Lojas onde o produto já está. */
      storeIds: string[];
    }>;
  };
  sources: Array<{
    id: string;
    url: string;
    kind: "collection" | "product";
    domain: string;
    handle: string;
    title: string;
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
    /** Identifica o ficheiro atual (muda ao substituir a imagem). */
    version: string;
    /** Endereço na Shopify. "" enquanto se processa. */
    url: string;
    kind: "creative" | "reference";
    state: "candidate" | "chosen" | "discarded";
    bestSeller: boolean;
    winningHunter: boolean;
    /** Feita num pedido de criativos: tem conferência e aceita correções. */
    generated: boolean;
    check: string;
    checkNote: string;
    tags: string[];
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
    productTag: (b as { productTag?: string }).productTag ?? "",
    tagLocked:
      !!b.appliedAt ||
      (b.targets ?? []).length > 0 ||
      ((b.importItems ?? []) as Array<{ status?: string; baseProductId?: string }>).some(
        (i) => i.status === "done" || !!i.baseProductId,
      ),
    title: b.title,
    notes: b.notes ?? "",
    storeId: String(b.storeId),
    storeName: main?.name ?? "",
    storeDomain: main?.shopDomain ?? "",
    matchedAt: b.matchedAt ? new Date(b.matchedAt).toISOString() : null,
    appliedAt: b.appliedAt ? new Date(b.appliedAt).toISOString() : null,
    creativesOkAt: b.creativesOkAt ? new Date(b.creativesOkAt).toISOString() : null,
    publishedAt: b.publishedAt ? new Date(b.publishedAt).toISOString() : null,
    importInfo: {
      storeIds: (b.importStoreIds ?? []).map(String),
      chosen: Boolean(b.importStoresChosen),
      ownCollectionUrl: b.ownCollectionUrl ?? "",
      collectionTag: b.importCollectionTag ?? "",
      collectionTitle: b.importCollectionTitle ?? "",
      importedAt: b.importedAt ? new Date(b.importedAt).toISOString() : null,
      templates: { ...((b.importTemplates ?? {}) as Record<string, string>) },
      origin: (() => {
        const o = b.origin as { kind?: string; at?: string; sender?: string; text?: string } | null;
        return o?.kind ? { kind: o.kind, at: o.at ?? "", sender: o.sender ?? "", text: o.text ?? "" } : null;
      })(),
      run: (() => {
        const r = b.importRun as { until?: string | null; message?: string; done?: number; total?: number } | null;
        if (!r) return null;
        return {
          running: Boolean(r.until && new Date(r.until) > new Date()),
          message: r.message ?? "",
          done: r.done ?? 0,
          total: r.total ?? 0,
        };
      })(),
      plan: (b.importPlan ?? null) as ImportPlan | null,
      confirmedAt: b.importConfirmedAt ? new Date(b.importConfirmedAt).toISOString() : null,
      report: (b.importReport ?? null) as ImportReport | null,
      review: (() => {
        const r = b.importReview as { status?: string; note?: string; at?: Date | string } | null;
        if (!r || (r.status !== "ok" && r.status !== "changes")) return null;
        return { status: r.status, note: r.note ?? "", at: r.at ? new Date(r.at).toISOString() : "" };
      })(),
      collectionUrls: Object.entries((b.importCollectionUrls ?? {}) as Record<string, string>)
        .filter(([, url]) => !!url)
        .map(([id, url]) => ({ storeId: id, storeName: name.get(id) ?? "", url }))
        .sort((x, y) => (x.storeId === String(b.storeId) ? -1 : y.storeId === String(b.storeId) ? 1 : 0)),
      items: ((b.importItems ?? []) as Array<Record<string, unknown>>).map((i) => ({
        sourceKey: String(i.sourceKey ?? ""),
        title: String(i.baseTitle ?? i.title ?? ""),
        imageUrl: String(i.imageUrl ?? ""),
        status: String(i.status ?? "pending"),
        error: String(i.error ?? ""),
        existing: Boolean(i.existing),
        jel: String(i.jel ?? ""),
        storeIds: Object.keys((i.stores as Record<string, string> | undefined) ?? {}),
      })),
    },
    sources: b.sources.map((s) => ({
      id: String(s._id),
      url: s.url,
      kind: s.kind as "collection" | "product",
      domain: s.domain,
      handle: s.handle,
      title: s.title ?? "",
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
      version: fileVersion(a.fileId),
      url: a.url ?? "",
      kind: a.kind as "creative" | "reference",
      state: a.state as "candidate" | "chosen" | "discarded",
      bestSeller: Boolean(a.bestSeller),
      winningHunter: Boolean(a.winningHunter),
      generated: Boolean(a.jobId),
      check: a.check ?? "",
      checkNote: a.checkNote ?? "",
      tags: a.tags ?? [],
      note: a.note ?? "",
      originalName: a.originalName ?? "",
      size: a.size ?? 0,
      width: a.width ?? 0,
      height: a.height ?? 0,
    })),
  };
}
