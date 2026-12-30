"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import { approvableBuild } from "@/lib/collection-flow/access";
import { createFromBestSellers } from "@/lib/collection-flow/best-sellers";
import { cancelJob, finishByHand, requestCorrection, requestCreatives, takeByHand, type CreativeRequest } from "@/lib/collection-flow/jobs";
import { addPieces, decideQuote, removePhoto, removePiece, syncPieces } from "@/lib/collection-flow/pieces";

export type FlowResult = { ok?: boolean; error?: string };

async function run<T extends object>(work: (user: CurrentUser) => Promise<T | void>): Promise<FlowResult & Partial<T>> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    const out = await work(user);
    revalidatePath("/operacao/montagem", "layout");
    return { ok: true, ...(out ?? {}) } as FlowResult & Partial<T>;
  } catch (e) {
    const issue = (e as { issues?: { message?: string }[] }).issues?.[0]?.message;
    return { error: issue ?? (e instanceof Error ? e.message : "Erro inesperado.") } as FlowResult & Partial<T>;
  }
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(String).slice(0, 100) : []);

export async function readPiecesAction(buildId: string): Promise<FlowResult> {
  return run(async (user) => {
    await approvableBuild(user, String(buildId));
    const { errors } = await syncPieces(String(buildId), user.workspaceId);
    if (errors.length) throw new Error(errors[0]);
  });
}
export async function addPiecesAction(buildId: string, keys: string[]): Promise<FlowResult> {
  return run((user) => addPieces(user, String(buildId), list(keys)));
}
export async function removePieceAction(pieceId: string): Promise<FlowResult> {
  return run((user) => removePiece(user, String(pieceId)));
}
export async function decideQuoteAction(pieceId: string, costEur: number | null): Promise<FlowResult> {
  return run((user) => decideQuote(user, String(pieceId), costEur == null ? null : Number(costEur)));
}
export async function removePhotoAction(pieceId: string, photoId: string): Promise<FlowResult> {
  return run((user) => removePhoto(user, String(pieceId), String(photoId)));
}
export async function requestCreativesAction(r: CreativeRequest): Promise<FlowResult> {
  return run((user) =>
    requestCreatives(user, { buildId: String(r.buildId), pieceIds: list(r.pieceIds), referenceAssetId: String(r.referenceAssetId ?? ""), formats: list(r.formats), count: Number(r.count), style: String(r.style ?? ""), note: String(r.note ?? "") }),
  );
}
export async function requestCorrectionAction(assetId: string, note: string): Promise<FlowResult> {
  return run((user) => requestCorrection(user, String(assetId), String(note ?? "")));
}
export async function jobAction(jobId: string, what: "cancel" | "take" | "finish"): Promise<FlowResult> {
  return run((user) => (what === "cancel" ? cancelJob : what === "take" ? takeByHand : finishByHand)(user, String(jobId)));
}
export async function bestSellersAction(i: { competitorId: string; storeId: string; links: string[]; tag: string; title: string }): Promise<FlowResult & { buildId?: string; warning?: string }> {
  return run((user) => createFromBestSellers(user, { competitorId: String(i.competitorId), storeId: String(i.storeId), links: list(i.links), tag: String(i.tag), title: String(i.title) }));
}
