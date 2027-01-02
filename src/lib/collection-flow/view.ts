import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { ASSISTANT_SHORT, isAssistant } from "@/lib/agents/core";
import { creativeAssistant } from "@/lib/agents/keys";
import { canApprove } from "@/lib/collection-approval";
import type { ImportItem } from "@/lib/collection-build/direct-import";
import type { JobStatus } from "@/lib/collection-flow/creative-core";
import { isCountry } from "@/lib/agency/launch-core";
import { resultOf, type StoredResult } from "@/lib/collection-flow/results";
import { CHECKPOINTS } from "@/lib/collection-flow/results-core";
import { packageLink } from "@/lib/collection-flow/agency-link";
import { AgencyPackage } from "@/models/AgencyPackage";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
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
  photos: { id: string; name: string; url: string }[];
};
export type FlowJob = {
  id: string; status: JobStatus; manual: boolean; correction: boolean; attempts: number; count: number; delivered: number; formats: string[]; note: string; error: string; by: string; /** Assistente que o fez. */ doneBy: string; at: string;
  prompt: string; pieceIds: string[]; referenceAssetId: string | null;
};
export type DraftState = { total: number; done: number; waiting: number; errors: { title: string; error: string }[]; running: boolean; message: string; ready: boolean; /** Há peças sem fotografias do fornecedor, que levam as da origem. */ sourcePhotos: boolean };
export type AgencyView = {
  ready: boolean; groupChosen: boolean; countries: string[]; headlines: string[]; descriptions: string[]; chosen: number; creativesOk: boolean;
  sent: { at: string; byName: string; link: string; expiresAt: string; message: string; messageError: string; receivedAt: string | null; liveAt: string | null; open: boolean; results: (StoredResult & { days: number })[]; conclusion: string } | null;
};
export type FlowView = {
  agency: AgencyView;
  drafts: DraftState;
  publication: { status: string; byName: string; at: string; error: string; pageUrl: string; busy: boolean } | null;
  /** Quem está escolhido para fazer os criativos. */
  creativeBy: { name: string; connected: boolean };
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
  const [pkg, chosen, store, bridge] = await Promise.all([
    AgencyPackage.findOne({ buildId: b._id, active: true }).lean(),
    CollectionBuildAsset.countDocuments({ buildId: b._id, kind: "creative", state: "chosen", deletedAt: null }),
    Store.findById(b.storeId).select("analyticsSessionCountry").lean(),
    WhatsAppBridge.findOne({ key: "default", workspaceId: b.workspaceId }).select("agencyChatJid").lean(),
  ]);
  const message = pkg?.outboxId ? await WhatsAppOutbox.findById(pkg.outboxId).select("status error").lean() : null;
  const texts = b.adTexts as { headlines?: string[]; descriptions?: string[] } | null;
  const country = (store?.analyticsSessionCountry ?? "").toUpperCase();
  const items = (b.importItems ?? []) as ImportItem[];
  const run = b.importRun as { until?: string | null; message?: string } | null;
  const now = new Date();
  const approver = canApprove(user, String(b.storeId));
  return {
    agency: {
      ready: Boolean(b.publishedAt) && b.publication?.status === "publicada", groupChosen: Boolean(bridge?.agencyChatJid), countries: isCountry(country) ? [country] : [], headlines: texts?.headlines ?? [], descriptions: texts?.descriptions ?? [], chosen,
      creativesOk: Boolean(b.creativesOkAt),
      sent: pkg
        ? {
            // A ligação abre sem sessão: só a vê quem pode enviar.
            at: pkg.approvedAt.toISOString(), byName: pkg.approvedByName ?? "", link: approver ? packageLink(pkg) : "", expiresAt: pkg.expiresAt.toISOString(), message: message?.status ?? "", messageError: message?.error ?? "",
            receivedAt: pkg.receivedAt?.toISOString() ?? null, liveAt: pkg.liveAt?.toISOString() ?? null, open: pkg.expiresAt > now,
            results: CHECKPOINTS.flatMap((days) => { const r = resultOf(pkg, days); return r ? [{ ...r, days }] : []; }), conclusion: pkg.conclusion?.text ?? "",
          }
        : null,
    },
    drafts: {
      total: pieces.length, done: items.filter((i) => i.status === "done").length, waiting: items.filter((i) => i.status === "awaiting_copy").length,
      errors: items.filter((i) => i.status === "error").map((i) => ({ title: i.title, error: i.error ?? "" })), running: Boolean(run?.until && new Date(run.until) > now), message: run?.message ?? "", ready: Boolean(b.importedAt), sourcePhotos: Boolean(b.importSourcePhotos) && pieces.some((p) => !p.photos.length),
    },
    publication: b.publication
      ? { status: b.publication.status, byName: b.publication.byName ?? "", at: b.publication.at.toISOString(), error: b.publication.error ?? "", pageUrl: b.publication.pageUrl ?? "", busy: b.publication.status === "a_publicar" && Boolean(b.publication.lockedUntil && b.publication.lockedUntil > now) }
      : null,
    canApprove: approver,
    tags: b.flowTags ?? [],
    unread: b.sources.some((s) => !s.fetchedAt),
    pieces: pieces.map((p) => {
      const cost = acceptedCost(p);
      return {
        id: String(p._id), key: p.key, title: p.title || p.key, link: p.link ?? "", imageUrl: p.imageUrl ?? "", price: p.price ?? 0,
        quote: { status: p.quote?.status === "aceite" && cost == null ? "pedida" : (p.quote?.status ?? "por_pedir"), offeredEur: p.quote?.offeredEur ?? null, costEur: cost, note: p.quote?.note ?? "", byName: p.quote?.byName ?? "" },
        photos: p.photos.map((f) => ({ id: String(f._id), name: f.name ?? "", url: f.url ?? "" })),
      };
    }),
    available,
    creativeBy: await creativeAssistant(user.workspaceId),
    jobs: await Promise.all(
      jobs.map(async (j) => ({
        id: String(j._id), status: j.status, manual: j.manual, correction: Boolean(j.rootAssetId), attempts: j.attempts, count: j.count, delivered: j.delivered, formats: j.formats, note: j.note ?? "", error: j.error ?? "",
        by: j.requestedByName ?? "", doneBy: j.status !== "em_fila" && isAssistant(j.assistant) ? ASSISTANT_SHORT[j.assistant] : "", at: j.createdAt.toISOString(), pieceIds: j.pieceIds.map(String), referenceAssetId: j.referenceAssetId ? String(j.referenceAssetId) : null,
        prompt: ["em_fila", "a_trabalhar", "falhou"].includes(j.status) ? (await jobBrief(j)).prompt : "",
      })),
    ),
  };
}
