import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CsReviewItem, type CsReviewItemDoc } from "@/models/CsReviewItem";

export type ReviewStatus = "por_avaliar" | "decidido" | "descartado";

export type ReviewItemView = {
  id: string;
  area: string;
  title: string;
  detail: string;
  proposal: string;
  source: string;
  store: string;
  createdBy: string;
  status: ReviewStatus;
  decision: string;
  decidedAt: string | null;
  createdAt: string;
};

export async function loadReviewItems(workspaceId: string): Promise<ReviewItemView[]> {
  await connectToDatabase();
  const rows = await CsReviewItem.find({ workspaceId: new mongoose.Types.ObjectId(workspaceId), deletedAt: null })
    .sort({ createdAt: -1 })
    .limit(500)
    .lean<CsReviewItemDoc[]>();
  return rows.map((r) => ({
    id: String(r._id),
    area: r.area ?? "rotina",
    title: r.title,
    detail: r.detail ?? "",
    proposal: r.proposal ?? "",
    source: r.source ?? "",
    store: r.store ?? "",
    createdBy: r.createdBy ?? "",
    status: (r.status as ReviewStatus) ?? "por_avaliar",
    decision: r.decision ?? "",
    decidedAt: r.decidedAt ? new Date(r.decidedAt).toISOString() : null,
    createdAt: new Date(r.createdAt as Date).toISOString(),
  }));
}
