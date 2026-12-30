import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { connectToDatabase } from "@/lib/db";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";
import { Store } from "@/models/Store";

/** A coleção com aprovação, só para quem a pode aprovar nessa loja. */
export async function approvableBuild(user: CurrentUser, buildId: string): Promise<CollectionBuildDoc> {
  if (!mongoose.isValidObjectId(buildId)) throw new Error("Coleção não encontrada.");
  await connectToDatabase();
  const b = await CollectionBuild.findOne({ _id: buildId, workspaceId: user.workspaceId, approvalFlow: true, deletedAt: null }).lean();
  if (!b) throw new Error("Coleção não encontrada.");
  if (!canApprove(user, String(b.storeId))) throw new Error(NO_APPROVAL);
  return b;
}

export async function mainStore(build: Pick<CollectionBuildDoc, "storeId" | "workspaceId">) {
  const store = await Store.findOne({ _id: build.storeId, workspaceId: build.workspaceId, deletedAt: null }).lean();
  if (!store) throw new Error("Loja principal não encontrada.");
  return store;
}
