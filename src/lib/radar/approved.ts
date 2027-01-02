import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { sizedImage } from "@/lib/collection-build/creatives";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import type { ImportItem } from "@/lib/collection-build/direct-import";
import { addWholeSource } from "@/lib/collection-flow/pieces";
import { connectToDatabase } from "@/lib/db";
import { adLibraryUrl, countryCode } from "@/lib/radar/core";
import { approvedState, type BuildFacts } from "@/lib/radar/approved-core";
import type { ApproveMode } from "@/lib/radar/decision-core";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { ResearchSuggestion, type ResearchSuggestionDoc } from "@/models/ResearchSuggestion";

export type ApprovedView = {
  id: string; title: string; pageName: string; domain: string; country: string; tags: string[]; adUrl: string | null; imageUrl: string;
  buildId: string; build: string; at: string; by: string; state: string; running: boolean; canAct: boolean; /** Há página de produto do concorrente para mostrar. */ canCopy: boolean;
  hasReference: boolean; hasCreative: boolean; creativesProblem: string | null; importProblem: string | null;
};

function factsOf(s: Pick<ResearchSuggestionDoc, "kind">, b: CollectionBuildDoc | null | undefined): BuildFacts | null {
  if (!b) return null;
  const items = (b.importItems ?? []) as ImportItem[];
  const run = b.importRun as { until?: string | null } | null;
  return {
    kind: s.kind ?? "", approvalFlow: Boolean(b.approvalFlow), published: Boolean(b.publishedAt), publishing: Boolean(b.publication), creativesOk: Boolean(b.creativesOkAt), imported: Boolean(b.importedAt),
    running: Boolean(run?.until && new Date(run.until) > new Date()), waitingCopy: items.filter((i) => i.status === "awaiting_copy").length, drafts: items.filter((i) => i.status === "done").length,
  };
}

/** As aprovadas, da mais recente para a mais antiga. */
export async function loadApproved(user: CurrentUser): Promise<ApprovedView[]> {
  await connectToDatabase();
  const workspaceId = new mongoose.Types.ObjectId(user.workspaceId);
  const rows = await ResearchSuggestion.find({ workspaceId, status: "aprovada", buildId: { $ne: null } }).sort({ "decision.at": -1 }).limit(50).lean();
  if (!rows.length) return [];
  const ids = rows.map((r) => r.buildId!);
  const [builds, assets] = await Promise.all([
    CollectionBuild.find({ _id: { $in: ids }, workspaceId, deletedAt: null }).select("tag title storeId approvalFlow publishedAt publication creativesOkAt importedAt importRun importItems.status").lean(),
    CollectionBuildAsset.find({ workspaceId, suggestionId: { $in: rows.map((r) => r._id) }, state: { $ne: "discarded" }, deletedAt: null }).select("suggestionId buildId kind state").lean(),
  ]);
  return rows.map((r) => {
    const b = builds.find((x) => String(x._id) === String(r.buildId));
    const facts = factsOf(r, b as CollectionBuildDoc | undefined);
    const s = approvedState(facts);
    const mine = assets.filter((a) => String(a.suggestionId) === String(r._id) && String(a.buildId) === String(r.buildId));
    return {
      id: String(r._id), title: r.title && !r.title.includes("{{") ? r.title : r.pageName || "Sem título", pageName: r.pageName ?? "", domain: r.domain ?? "", country: countryCode(r.country ?? "") ?? r.country ?? "", tags: r.tags,
      adUrl: r.adId ? adLibraryUrl(r.adId) : null, imageUrl: sizedImage(r.image?.url ?? "", 256), buildId: b ? String(b._id) : "", build: b ? `${b.tag} · ${b.title}` : "", at: r.decision?.at?.toISOString() ?? "", by: r.decision?.byName ?? "",
      state: s.label, running: Boolean(facts?.running), canCopy: Boolean(b?.approvalFlow && r.kind !== "page" && r.storeLink), canAct: Boolean(b && canApprove(user, String(b.storeId))), hasReference: mine.some((a) => a.kind === "reference"), hasCreative: mine.some((a) => a.kind === "creative" && a.state === "chosen"),
      creativesProblem: s.creativesProblem, importProblem: s.importProblem,
    };
  });
}

async function approvedOf(user: CurrentUser, id: string) {
  if (!mongoose.isValidObjectId(id)) throw new Error("Sugestão não encontrada.");
  await connectToDatabase();
  const s = await ResearchSuggestion.findOne({ _id: id, workspaceId: user.workspaceId, status: "aprovada" }).lean();
  if (!s) throw new Error("Esta sugestão não está aprovada.");
  const b = s.buildId ? await CollectionBuild.findOne({ _id: s.buildId, workspaceId: user.workspaceId, deletedAt: null }).lean() : null;
  if (b && !canApprove(user, String(b.storeId))) throw new Error(NO_APPROVAL);
  return { s, b, state: approvedState(factsOf(s, b)) };
}

/** Os mesmos dois botões da aprovação, para mais tarde: a imagem do anúncio entra como referência ou como criativo. Repetir não duplica. */
export async function reuseImage(user: CurrentUser, id: string, mode: ApproveMode, confirmed: boolean): Promise<{ buildId: string }> {
  const { s, b, state } = await approvedOf(user, id);
  if (!b || state.creativesProblem) throw new Error(state.creativesProblem ?? "Coleção não encontrada.");
  if (!s.image?.fileId) throw new Error("Esta sugestão não tem imagem guardada.");
  const kind = mode === "refazer" ? ("reference" as const) : ("creative" as const);
  if (kind === "creative" && !confirmed) throw new Error("Confirme que quer usar a imagem de outra marca tal como está.");
  const state_ = kind === "creative" ? ("chosen" as const) : ("candidate" as const);
  const mine = { buildId: b._id, suggestionId: s._id, kind, deletedAt: null };
  if (await CollectionBuildAsset.exists({ ...mine, state: kind === "creative" ? "chosen" : { $ne: "discarded" } })) return { buildId: String(b._id) };
  if (kind === "creative" && (await CollectionBuildAsset.countDocuments({ buildId: b._id, kind, state: "chosen", deletedAt: null })) >= MAX_CHOSEN) throw new Error(`Essa coleção já tem ${MAX_CHOSEN} criativos escolhidos.`);
  const position = await CollectionBuildAsset.countDocuments({ buildId: b._id });
  await CollectionBuildAsset.updateOne(
    mine,
    {
      $set: { state: state_ },
      $setOnInsert: {
        workspaceId: s.workspaceId, tags: s.tags, fileId: s.image.fileId, url: s.image.url ?? "", width: s.image.width ?? 0, height: s.image.height ?? 0, size: s.image.size ?? 0, contentType: s.image.contentType ?? "image/jpeg",
        originalName: s.image.name ?? "", note: kind === "reference" ? "Anúncio de referência, para refazer." : "", position,
      },
    },
    { upsert: true },
  );
  return { buildId: String(b._id) };
}

/**
 * Prepara a importação da coleção aprovada: todas as peças da ligação, salvo se já tiverem sido escolhidas algumas dela.
 * As fotografias são as da origem nas peças que não tenham as do fornecedor. Quem chama arranca os rascunhos.
 */
export async function prepareImport(user: CurrentUser, id: string): Promise<{ buildId: string }> {
  const { s, b, state } = await approvedOf(user, id);
  if (!b || state.importProblem) throw new Error(state.importProblem ?? "Coleção não encontrada.");
  await addWholeSource(b, s.storeLink ?? "");
  await CollectionBuild.updateOne({ _id: b._id }, { $set: { importSourcePhotos: true } });
  return { buildId: String(b._id) };
}
