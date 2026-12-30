import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { canApprove } from "@/lib/collection-approval";
import type { ImportItem } from "@/lib/collection-build/direct-import";
import type { JobStatus } from "@/lib/collection-flow/creative-core";
import { jobBrief } from "@/lib/collection-flow/jobs";
import { acceptedCost } from "@/lib/collection-flow/pieces";
import { connectToDatabase } from "@/lib/db";
import { canAccessStore } from "@/lib/store-access";
import { AgentJob } from "@/models/AgentJob";
import { BuildPiece } from "@/models/BuildPiece";
import { CollectionBuild } from "@/models/CollectionBuild";

export type FlowPiece = {
  id: string; key: string; title: string; link: string; imageUrl: string; price: number;
  quote: { status: string; offeredEur: number | null; costEur: number | null; note: string; byName: string };
  photos: { id: string; name: string }[];
};
export type FlowJob = {
  id: string; status: JobStatus; manual: boolean; correction: boolean; attempts: number; count: number; delivered: number; formats: string[]; note: string; error: string; by: string; at: string;
  prompt: string; pieceIds: string[]; referenceAssetId: string | null;
};
export type DraftState = { total: number; done: number; waiting: number; errors: { title: string; error: string }[]; running: boolean; message: string; ready: boolean };
export type FlowView = {
  drafts: DraftState;
  publication: { status: string; byName: string; at: string; error: string; pageUrl: string; busy: boolean } | null;
  canApprove: boolean; tags: string[]; unread: boolean;
  pieces: FlowPiece[]; available: { key: string; title: string; imageUrl: string; price: number }[]; jobs: FlowJob[];
};

/** O que a Montagem mostra a mais nas coleções com aprovação. null nas outras. */
export async function loadFlow(user: CurrentUser, buildId: string): Promise<FlowView | null> {
  if (!mongoose.isValidObjectId(buildId)) return null;
  await connectToDatabase();
  const b = await CollectionBuild.findOne({ _id: buildId, workspaceId: user.workspaceId, approvalFlow: true, deletedAt: null }).lean();
  if (!b || !canAccessStore(user.storeAccess, String(b.storeId))) return null;
  const [pieces, jobs] = await Promise.all([BuildPiece.find({ buildId: b._id }).sort({ createdAt: 1 }).lean(), AgentJob.find({ buildId: b._id }).sort({ createdAt: -1 }).limit(20).lean()]);
  const have = new Set(pieces.map((p) => p.key));
  const available = [...new Map(b.sources.flatMap((s) => s.products ?? []).filter((p) => !have.has(p.key)).map((p) => [p.key, { key: p.key, title: p.title ?? "", imageUrl: p.imageUrl ?? "", price: p.price ?? 0 }])).values()];
  const items = (b.importItems ?? []) as ImportItem[];
  const run = b.importRun as { until?: string | null; message?: string } | null;
  const now = new Date();
  return {
    drafts: {
      total: pieces.length, done: items.filter((i) => i.status === "done").length, waiting: items.filter((i) => i.status === "awaiting_copy").length,
      errors: items.filter((i) => i.status === "error").map((i) => ({ title: i.title, error: i.error ?? "" })), running: Boolean(run?.until && new Date(run.until) > now), message: run?.message ?? "", ready: Boolean(b.importedAt),
    },
    publication: b.publication
      ? { status: b.publication.status, byName: b.publication.byName ?? "", at: b.publication.at.toISOString(), error: b.publication.error ?? "", pageUrl: b.publication.pageUrl ?? "", busy: b.publication.status === "a_publicar" && Boolean(b.publication.lockedUntil && b.publication.lockedUntil > now) }
      : null,
    canApprove: canApprove(user, String(b.storeId)),
    tags: b.flowTags ?? [],
    unread: b.sources.some((s) => !s.fetchedAt),
    pieces: pieces.map((p) => {
      const cost = acceptedCost(p);
      return {
        id: String(p._id), key: p.key, title: p.title || p.key, link: p.link ?? "", imageUrl: p.imageUrl ?? "", price: p.price ?? 0,
        quote: { status: p.quote?.status === "aceite" && cost == null ? "pedida" : (p.quote?.status ?? "por_pedir"), offeredEur: p.quote?.offeredEur ?? null, costEur: cost, note: p.quote?.note ?? "", byName: p.quote?.byName ?? "" },
        photos: p.photos.map((f) => ({ id: String(f._id), name: f.name ?? "" })),
      };
    }),
    available,
    jobs: await Promise.all(
      jobs.map(async (j) => ({
        id: String(j._id), status: j.status, manual: j.manual, correction: Boolean(j.rootAssetId), attempts: j.attempts, count: j.count, delivered: j.delivered, formats: j.formats, note: j.note ?? "", error: j.error ?? "",
        by: j.requestedByName ?? "", at: j.createdAt.toISOString(), pieceIds: j.pieceIds.map(String), referenceAssetId: j.referenceAssetId ? String(j.referenceAssetId) : null,
        prompt: ["em_fila", "a_trabalhar", "falhou"].includes(j.status) ? (await jobBrief(j)).prompt : "",
      })),
    ),
  };
}
