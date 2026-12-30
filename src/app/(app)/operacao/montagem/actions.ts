"use server";

import { redirect } from "next/navigation";
import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { canAccessStore } from "@/lib/store-access";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { ProductReference } from "@/models/ProductReference";
import {
  applyTargetStep,
  applyToMainStore,
  matchBuild,
  newSourceLink,
  prepareTargets,
  refreshSources,
  removeTarget,
  type ApplyResult,
} from "@/lib/collection-build/service";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { tagSchema } from "@/lib/collection-build/tag";
import { ensureCollectionBuildIndexes } from "@/lib/collection-build/indexes";
import { findOwnStore, resolveOwnCollection } from "@/lib/collection-build/direct-import";
import { buildImportReport } from "@/lib/collection-build/import-report";
import { loadPause } from "@/lib/automation-pause";
import { runImportInBackground } from "@/lib/collection-build/import-runner";
import { storeProductTemplates, type StoreTemplates } from "@/lib/collection-build/product-templates";
import { parseSourceLink } from "@/lib/collection-build/source-links";
import { closeReviewTask, openReviewTask } from "@/lib/collection-build/review-task";
import { copyImagesToStore } from "@/lib/collection-build/assets";
import type { StoreLean } from "@/lib/collection-build/service";

type Result<T = object> = ({ ok: true } & T) | { ok?: false; error: string };



async function editor() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  if (roleRank(user.role) < roleRank("editor")) throw new Error("Sem permissão.");
  await connectToDatabase();
  return user;
}

function fail(e: unknown): { error: string } {
  // Erros de validação: só a mensagem, nunca o JSON do zod.
  const issues = (e as { issues?: Array<{ message?: string }> } | null)?.issues;
  if (Array.isArray(issues)) return { error: issues[0]?.message ?? "Dados inválidos." };
  return { error: e instanceof Error ? e.message : "Erro inesperado." };
}

function refreshTasks() {
  revalidatePath("/operacao");
  revalidatePath("/operacao/tarefas");
}

function refresh(id?: string) {
  revalidatePath("/operacao/montagem");
  if (id) revalidatePath(`/operacao/montagem/${id}`);
}

export async function createBuildAction(input: {
  tag: string;
  title: string;
  storeId: string;
}): Promise<Result<{ id: string }>> {
  try {
    const user = await editor();
    const tag = tagSchema.parse(input.tag).toUpperCase();
    const title = z
      .string()
      .trim()
      .min(1, "Escreva o nome da coleção.")
      .max(120, "O nome pode ter até 120 caracteres.")
      .parse(input.title);
    if (!canAccessStore(user.storeAccess, input.storeId)) return { error: "Sem acesso a esta loja." };
    const store = await Store.findOne({ _id: input.storeId, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!store) return { error: "Loja não encontrada." };
    // A mesma etiqueta pode ser usada noutra pasta: cada criação é sempre uma pasta nova.
    await ensureCollectionBuildIndexes();
    const doc = await CollectionBuild.create({
      workspaceId: user.workspaceId,
      tag,
      title,
      storeId: store._id,
      createdBy: user.id,
    });
    refresh();
    return { ok: true, id: String(doc._id) };
  } catch (e) {
    return fail(e);
  }
}

export async function updateBuildAction(input: {
  id: string;
  title?: string;
  notes?: string;
  /** Etiqueta da coleção (só enquanto nenhum produto foi importado). */
  tag?: string;
  /** Etiqueta extra dos produtos importados (opcional, "" = nenhuma). */
  productTag?: string;
}): Promise<Result> {
  try {
    const user = await editor();
    const patch: Record<string, string> = {};
    if (input.title !== undefined) patch.title = z.string().trim().min(1).max(120).parse(input.title);
    if (input.notes !== undefined) patch.notes = z.string().max(2000).parse(input.notes);
    if (input.productTag !== undefined) {
      patch.productTag = z
        .string()
        .trim()
        .max(40, "A etiqueta dos produtos pode ter até 40 caracteres.")
        .refine((v) => !v.includes(","), "A etiqueta dos produtos não pode ter vírgulas.")
        .parse(input.productTag);
    }
    if (input.tag !== undefined) {
      const tag = tagSchema.parse(input.tag).toUpperCase();
      const b = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null })
        .select("tag appliedAt targets importItems")
        .lean();
      if (!b) return { error: "Montagem não encontrada." };
      const imported =
        !!b.appliedAt ||
        (b.targets ?? []).length > 0 ||
        ((b.importItems ?? []) as Array<{ status?: string; baseProductId?: string }>).some(
          (i) => i.status === "done" || !!i.baseProductId,
        );
      if (tag !== b.tag && imported) {
        return { error: "Já há produtos importados com a etiqueta atual: a etiqueta da coleção já não pode ser alterada." };
      }
      patch.tag = tag;
    }
    await CollectionBuild.updateOne({ _id: input.id, workspaceId: user.workspaceId }, { $set: patch });
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** As imagens acabaram de carregar: cria a tarefa «Avaliar os criativos», se ainda não houver uma aberta. */
export async function creativesUploadedAction(id: string): Promise<Result<{ created: boolean }>> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null })
      .select("workspaceId storeId tag title creativesOkAt publishedAt createdBy")
      .lean();
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    const created = await openReviewTask(build);
    if (created) refreshTasks();
    return { ok: true, created };
  } catch (e) {
    return fail(e);
  }
}

/** Marca os criativos escolhidos como OK (prontos a carregar) ou reabre-os. */
export async function setCreativesOkAction(input: { id: string; ok: boolean }): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!build) return { error: "Montagem não encontrada." };
    if (build.approvalFlow && !canApprove(user, String(build.storeId))) return { error: NO_APPROVAL };
    if (input.ok) {
      const chosen = await CollectionBuildAsset.countDocuments({
        buildId: build._id,
        kind: "creative",
        state: "chosen",
        deletedAt: null,
      });
      if (chosen === 0) return { error: "Escolha pelo menos um criativo antes de marcar como OK." };
    }
    await CollectionBuild.updateOne(
      { _id: input.id, workspaceId: user.workspaceId },
      { $set: { creativesOkAt: input.ok ? new Date() : null } },
    );
    if (input.ok) await closeReviewTask(user.workspaceId, input.id);
    else await openReviewTask({ ...build, creativesOkAt: null });
    refreshTasks();
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Lojas para onde importar (além da principal, que é a base) e, se já existir,
 * o link da coleção onde os produtos devem entrar.
 */
export async function setImportSettingsAction(input: {
  id: string;
  storeIds?: string[];
  ownCollectionUrl?: string;
  /** Product page por loja (ID → sufixo, "" = Default product); null = automático. */
  templates?: Record<string, string | null>;
}): Promise<Result<{ collectionTitle?: string; collectionTag?: string; addedSource?: string }>> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    if (input.storeIds) {
      const ids = input.storeIds.filter((s) => s !== String(build.storeId) && canAccessStore(user.storeAccess, s));
      build.set("importStoreIds", ids);
      build.importStoresChosen = true;
    }
    if (input.templates) {
      const next: Record<string, string> = { ...((build.importTemplates ?? {}) as Record<string, string>) };
      for (const [storeId, suffix] of Object.entries(input.templates)) {
        if (!canAccessStore(user.storeAccess, storeId)) continue;
        if (suffix === null) delete next[storeId];
        else next[storeId] = String(suffix).trim().toLowerCase().slice(0, 100);
      }
      build.importTemplates = next;
      build.markModified("importTemplates");
    }
    let out: { collectionTitle?: string; collectionTag?: string } = {};
    if (input.ownCollectionUrl !== undefined) {
      const url = input.ownCollectionUrl.trim();
      if (!url) {
        build.ownCollectionUrl = "";
        build.importCollectionTag = "";
        build.importCollectionTitle = "";
        build.importCollectionId = "";
      } else {
        // Produto de um concorrente: o lugar dele é nos links de origem.
        const link = parseSourceLink(url);
        if (link?.kind === "product" && !(await findOwnStore(link.domain, String(user.workspaceId)))) {
          const known = build.sources.some(
            (s) => s.kind === "product" && s.domain === link.domain && s.handle === link.handle,
          );
          if (!known) build.sources.push(newSourceLink(url));
          await build.save();
          await refreshSources(input.id, user.workspaceId);
          refresh(input.id);
          return { ok: true, addedSource: link.domain };
        }
        const c = await resolveOwnCollection(url, String(user.workspaceId));
        build.ownCollectionUrl = url;
        build.importCollectionTag = c.tag;
        build.importCollectionTitle = c.title;
        build.importCollectionId = c.storeId === String(build.storeId) ? c.collectionId : "";
        out = { collectionTitle: c.title, collectionTag: c.tag };
      }
      // A verificação do que já existe passa a incluir a coleção.
      build.importCheckedKeys = "";
      build.importCollectionTitles = null;
    }
    await build.save();
    refresh(input.id);
    return { ok: true, ...out };
  } catch (e) {
    return fail(e);
  }
}

/** Product pages de cada loja (loja principal e as outras), com quantos produtos usam cada uma. */
export async function productTemplatesAction(id: string): Promise<Result<{ stores: StoreTemplates[] }>> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    const stores = (await Store.find({
      workspaceId: user.workspaceId,
      platform: "shopify",
      deletedAt: null,
      status: { $ne: "archived" },
      credentials: { $exists: true, $ne: null },
    }).lean()) as unknown as StoreLean[];
    const usable = stores.filter((s) => canAccessStore(user.storeAccess, String(s._id)));
    usable.sort((a, b) => (String(a._id) === String(build.storeId) ? -1 : String(b._id) === String(build.storeId) ? 1 : 0));
    return { ok: true, stores: await Promise.all(usable.map(storeProductTemplates)) };
  } catch (e) {
    return fail(e);
  }
}

/** Referência de produto: por usar, já utilizada ou descartada. */
export async function setProductReferenceStateAction(input: {
  id: string;
  state: "new" | "used" | "discarded";
}): Promise<Result> {
  try {
    const user = await editor();
    if (!["new", "used", "discarded"].includes(input.state)) return { error: "Estado inválido." };
    const ref = await ProductReference.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!ref || !canAccessStore(user.storeAccess, String(ref.storeId))) return { error: "Referência não encontrada." };
    ref.state = input.state;
    ref.usedAt = input.state === "used" ? new Date() : null;
    await ref.save();
    revalidatePath("/operacao/montagem");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Comentário da referência (ex.: «usar na pasta de casacos»). */
export async function setProductReferenceNoteAction(input: { id: string; note: string }): Promise<Result> {
  try {
    const user = await editor();
    const ref = await ProductReference.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!ref || !canAccessStore(user.storeAccess, String(ref.storeId))) return { error: "Referência não encontrada." };
    ref.note = String(input.note ?? "").slice(0, 1000);
    await ref.save();
    revalidatePath("/operacao/montagem");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Apaga a referência da lista (o ficheiro fica nos Ficheiros da Shopify). */
export async function deleteProductReferenceAction(id: string): Promise<Result> {
  try {
    const user = await editor();
    const ref = await ProductReference.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null });
    if (!ref || !canAccessStore(user.storeAccess, String(ref.storeId))) return { error: "Referência não encontrada." };
    ref.deletedAt = new Date();
    await ref.save();
    revalidatePath("/operacao/montagem");
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Marca a coleção como publicada (depois de publicar à mão) ou volta a «Pronta». */
export async function setPublishedAction(input: { id: string; published: boolean }): Promise<Result> {
  try {
    const user = await editor();
    if (await CollectionBuild.exists({ _id: input.id, workspaceId: user.workspaceId, approvalFlow: true })) return { error: "Esta coleção publica-se no separador «Publicar», depois do sim final." };
    const r = await CollectionBuild.updateOne(
      { _id: input.id, workspaceId: user.workspaceId, deletedAt: null },
      { $set: { publishedAt: input.published ? new Date() : null } },
    );
    if (!r.matchedCount) return { error: "Montagem não encontrada." };
    if (input.published) {
      await closeReviewTask(user.workspaceId, input.id);
      refreshTasks();
    }
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Duplica uma pasta (links de origem, criativos e referências) para outra loja
 * ou para a mesma. Noutra loja, as imagens são copiadas para os Ficheiros dela,
 * para a cópia não depender da loja de origem. Produtos importados não são copiados.
 */
export async function duplicateBuildAction(input: {
  id: string;
  storeId: string;
  title: string;
}): Promise<Result<{ id: string; skipped: number }>> {
  try {
    const user = await editor();
    const title = z
      .string()
      .trim()
      .min(1, "Escreva o nome da coleção.")
      .max(120, "O nome pode ter até 120 caracteres.")
      .parse(input.title);
    const src = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!src || !canAccessStore(user.storeAccess, String(src.storeId))) return { error: "Pasta não encontrada." };
    if (!canAccessStore(user.storeAccess, input.storeId)) return { error: "Sem acesso a esta loja." };
    const store = await Store.findOne({ _id: input.storeId, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!store) return { error: "Loja não encontrada." };
    const sameStore = String(src.storeId) === String(store._id);

    const assets = await CollectionBuildAsset.find({ buildId: src._id, deletedAt: null }).sort({ position: 1 }).lean();
    // Noutra loja: só as imagens já processadas (com URL) podem ser copiadas.
    const usable = sameStore ? assets : assets.filter((a) => a.url);
    const copies = sameStore
      ? usable.map((a) => ({ fileId: a.fileId, url: a.url }))
      : (
          await copyImagesToStore(
            store as never,
            usable.map((a) => ({ url: a.url, filename: a.originalName || `criativo-${String(a._id)}.jpg` })),
          )
        ).map((fileId) => ({ fileId, url: "" }));

    await ensureCollectionBuildIndexes();
    const doc = await CollectionBuild.create({
      workspaceId: user.workspaceId,
      tag: src.tag,
      title,
      storeId: store._id,
      notes: src.notes ?? "",
      // A cópia de uma coleção com aprovação continua a precisar do sim final.
      approvalFlow: src.approvalFlow,
      flowTags: src.flowTags,
      sources: (src.sources ?? []).map((l) => {
        const { _id, ...rest } = l as typeof l & { _id?: unknown };
        void _id;
        return rest;
      }),
      createdBy: user.id,
    });
    if (usable.length) {
      await CollectionBuildAsset.insertMany(
        usable.map((a, i) => ({
          workspaceId: user.workspaceId,
          buildId: doc._id,
          kind: a.kind,
          state: a.state,
          bestSeller: a.bestSeller,
          winningHunter: a.winningHunter,
          note: a.note,
          originalName: a.originalName,
          contentType: a.contentType,
          size: a.size,
          width: a.width,
          height: a.height,
          fileId: copies[i].fileId,
          url: copies[i].url,
          position: a.position,
        })),
      );
    }
    // A pasta já está duplicada: uma falha na tarefa não pode parecer uma falha da cópia.
    if (await openReviewTask(doc).catch(() => false)) refreshTasks();
    refresh();
    return { ok: true, id: String(doc._id), skipped: assets.length - usable.length };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteBuildAction(id: string): Promise<Result> {
  try {
    const user = await editor();
    await CollectionBuild.updateOne({ _id: id, workspaceId: user.workspaceId }, { $set: { deletedAt: new Date() } });
    await closeReviewTask(user.workspaceId, id);
    refreshTasks();
    refresh();
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function addSourcesAction(input: { id: string; urls: string }): Promise<Result<{ errors: string[] }>> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!build) return { error: "Montagem não encontrada." };
    const errors: string[] = [];
    const existing = new Set(build.sources.map((s) => `${s.kind}:${s.domain}:${s.handle}`));
    for (const raw of input.urls.split(/\s+/).map((s) => s.trim()).filter(Boolean)) {
      try {
        const link = newSourceLink(raw);
        const key = `${link.kind}:${link.domain}:${link.handle}`;
        if (existing.has(key)) continue;
        existing.add(key);
        build.sources.push(link);
      } catch (e) {
        errors.push(`${raw}: ${e instanceof Error ? e.message : "inválido"}`);
      }
    }
    await build.save();
    await refreshSources(input.id, user.workspaceId);
    refresh(input.id);
    return { ok: true, errors };
  } catch (e) {
    return fail(e);
  }
}

export async function removeSourceAction(input: { id: string; linkId: string }): Promise<Result> {
  try {
    const user = await editor();
    await CollectionBuild.updateOne(
      { _id: input.id, workspaceId: user.workspaceId },
      { $pull: { sources: { _id: input.linkId } } },
    );
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function moveSourceAction(input: { id: string; linkId: string; dir: -1 | 1 }): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId });
    if (!build) return { error: "Montagem não encontrada." };
    const list = [...build.sources];
    const i = list.findIndex((s) => String(s._id) === input.linkId);
    const j = i + input.dir;
    if (i < 0 || j < 0 || j >= list.length) return { ok: true };
    [list[i], list[j]] = [list[j], list[i]];
    build.set("sources", list);
    await build.save();
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function refreshSourcesAction(id: string): Promise<Result> {
  try {
    const user = await editor();
    await refreshSources(id, user.workspaceId, true);
    refresh(id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function matchAction(id: string): Promise<Result<{ matched: number; total: number }>> {
  try {
    const user = await editor();
    const build = await matchBuild(id, user.workspaceId);
    refresh(id);
    const total = build.sources.reduce((n, s) => n + (s.products?.length ?? 0), 0);
    return { ok: true, matched: build.matches.length, total };
  } catch (e) {
    return fail(e);
  }
}

export async function applyMainAction(id: string): Promise<Result<{ result: ApplyResult }>> {
  try {
    const user = await editor();
    const result = await applyToMainStore(id, user.workspaceId);
    refresh(id);
    return { ok: true, result };
  } catch (e) {
    return fail(e);
  }
}

export async function prepareTargetsAction(input: { id: string; storeIds: string[] }): Promise<Result> {
  try {
    const user = await editor();
    const allowed = input.storeIds.filter((s) => canAccessStore(user.storeAccess, s));
    await prepareTargets(input.id, allowed, user.workspaceId);
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function removeTargetAction(input: { id: string; storeId: string }): Promise<Result> {
  try {
    const user = await editor();
    await removeTarget(input.id, input.storeId, user.workspaceId);
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function applyTargetStepAction(input: {
  id: string;
  storeId: string;
}): Promise<Result<{ more: boolean; created: number; status: string }>> {
  try {
    const user = await editor();
    const r = await applyTargetStep(input.id, input.storeId, user.workspaceId);
    refresh(input.id);
    if (r.error) return { error: r.error };
    return { ok: true, more: r.more, created: r.created, status: r.status };
  } catch (e) {
    return fail(e);
  }
}

/* Criativos e referências */

async function ownAsset(assetId: string, workspaceId: string) {
  const a = await CollectionBuildAsset.findOne({ _id: assetId, workspaceId, deletedAt: null });
  if (!a) throw new Error("Imagem não encontrada.");
  return a;
}

/** Com os criativos marcados como OK, a escolha fica bloqueada até reabrir. */
async function assertCreativesOpen(buildId: unknown) {
  const b = await CollectionBuild.findById(buildId).select("creativesOkAt").lean();
  if (b?.creativesOkAt) throw new Error("Os criativos estão marcados como OK. Reabra-os para mudar a escolha.");
}

export async function setAssetStateAction(input: {
  assetId: string;
  state: "candidate" | "chosen" | "discarded";
}): Promise<Result> {
  try {
    const user = await editor();
    const a = await ownAsset(input.assetId, user.workspaceId);
    if (a.kind === "creative") await assertCreativesOpen(a.buildId);
    if (input.state === "chosen" && a.state !== "chosen") {
      const n = await CollectionBuildAsset.countDocuments({
        buildId: a.buildId,
        kind: "creative",
        state: "chosen",
        deletedAt: null,
      });
      if (n >= MAX_CHOSEN) return { error: `Já tem ${MAX_CHOSEN} criativos escolhidos. Retire um primeiro.` };
    }
    a.state = input.state;
    await a.save();
    refresh(String(a.buildId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function toggleBestSellerAction(assetId: string): Promise<Result> {
  try {
    const user = await editor();
    const a = await ownAsset(assetId, user.workspaceId);
    if (a.kind === "creative") await assertCreativesOpen(a.buildId);
    a.bestSeller = !a.bestSeller;
    await a.save();
    refresh(String(a.buildId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Marca/desmarca o criativo como validado no WinningHunter (gasto > 1000 €). Pode mudar a qualquer momento. */
export async function toggleWinningHunterAction(assetId: string): Promise<Result> {
  try {
    const user = await editor();
    const a = await ownAsset(assetId, user.workspaceId);
    a.winningHunter = !a.winningHunter;
    await a.save();
    refresh(String(a.buildId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Retira as imagens repetidas (mesmo nome e tamanho) de uma pasta. Fica uma de
 * cada, com o que estava marcado em qualquer das cópias: escolhida, best
 * seller, WinningHunter e comentário. As cópias saem como no «Retirar».
 */
export async function removeDuplicatesAction(buildId: string): Promise<Result<{ removed: number }>> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: buildId, workspaceId: user.workspaceId, deletedAt: null })
      .select("_id")
      .lean();
    if (!build) return { error: "Montagem não encontrada." };
    const assets = await CollectionBuildAsset.find({ buildId: build._id, deletedAt: null }).sort({
      position: 1,
      createdAt: 1,
    });
    const groups = new Map<string, typeof assets>();
    for (const a of assets) {
      const key = `${a.kind}|${a.originalName}|${a.size}`;
      groups.set(key, [...(groups.get(key) ?? []), a]);
    }
    let removed = 0;
    const now = new Date();
    for (const group of groups.values()) {
      if (group.length < 2) continue;
      // Fica a primeira que já tem a imagem pronta na loja.
      const keep = group.find((a) => a.url) ?? group[0];
      const states = group.map((a) => a.state);
      keep.state = states.includes("chosen") ? "chosen" : states.every((s) => s === "discarded") ? "discarded" : "candidate";
      keep.bestSeller = group.some((a) => a.bestSeller);
      keep.winningHunter = group.some((a) => a.winningHunter);
      keep.note = keep.note || group.find((a) => a.note)?.note || "";
      await keep.save();
      for (const a of group) {
        if (a === keep) continue;
        a.deletedAt = now;
        await a.save();
        removed += 1;
      }
    }
    refresh(buildId);
    return { ok: true, removed };
  } catch (e) {
    return fail(e);
  }
}

export async function setAssetNoteAction(input: { assetId: string; note: string }): Promise<Result> {
  try {
    const user = await editor();
    const a = await ownAsset(input.assetId, user.workspaceId);
    a.note = input.note.slice(0, 1000);
    await a.save();
    refresh(String(a.buildId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

export async function deleteAssetAction(assetId: string): Promise<Result> {
  try {
    const user = await editor();
    const a = await ownAsset(assetId, user.workspaceId);
    a.deletedAt = new Date();
    await a.save();
    refresh(String(a.buildId));
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/**
 * Validação da importação pelo Emanuel: «Está bem» ou «Pedir alterações» (com nota).
 * O Chefe lê a nota com collection_import_report e faz as alterações.
 */
export async function setImportReviewAction(input: {
  id: string;
  status: "ok" | "changes" | null;
  note?: string;
}): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    const note = z.string().trim().max(2000, "A nota pode ter até 2000 caracteres.").parse(input.note ?? "");
    if (input.status === "changes" && !note) return { error: "Escreva que alterações quer." };
    build.importReview =
      input.status === null ? null : { status: input.status, note, at: new Date(), by: user.id };
    build.markModified("importReview");
    await build.save();
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Volta a ler as lojas e refaz o relatório da importação. */
export async function refreshImportReportAction(id: string): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null })
      .select("storeId")
      .lean();
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    await buildImportReport(id);
    refresh(id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Confirma o resumo e importa no servidor (não é preciso deixar a página aberta). */
export async function confirmImportAction(id: string): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null });
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    if ((await loadPause()).paused) return { error: "Está tudo parado. Retome nas Definições para importar." };
    if (!build.importConfirmedAt) {
      build.importConfirmedAt = new Date();
      await build.save();
    }
    after(() => runImportInBackground(id).then(() => undefined));
    refresh(id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}

/** Ajuste pedido ao resumo, antes de confirmar (o Chefe lê-o e refaz o resumo). */
export async function setImportPlanNoteAction(input: { id: string; note: string }): Promise<Result> {
  try {
    const user = await editor();
    const build = await CollectionBuild.findOne({ _id: input.id, workspaceId: user.workspaceId, deletedAt: null });
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) return { error: "Montagem não encontrada." };
    if (!build.importPlan) return { error: "Esta montagem não tem resumo." };
    const note = z.string().trim().min(1, "Escreva o ajuste.").max(2000, "O ajuste pode ter até 2000 caracteres.").parse(input.note);
    build.importPlan = { ...(build.importPlan as Record<string, unknown>), note };
    build.markModified("importPlan");
    await build.save();
    refresh(input.id);
    return { ok: true };
  } catch (e) {
    return fail(e);
  }
}
