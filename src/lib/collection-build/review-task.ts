import "server-only";
import mongoose from "mongoose";
import { nextTaskNumber } from "@/lib/operation-tasks";
import { DEFAULT_APP_URL } from "@/lib/team-reminders";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { needsReview, reviewTaskRef } from "@/lib/collection-build/creatives";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { OperationTask } from "@/models/OperationTask";

type BuildForTask = {
  _id: mongoose.Types.ObjectId;
  workspaceId: mongoose.Types.ObjectId;
  storeId: mongoose.Types.ObjectId;
  tag: string;
  title: string;
  creativesOkAt?: Date | null;
  publishedAt?: Date | null;
  createdBy?: mongoose.Types.ObjectId | null;
};

/**
 * Tarefa automática «Avaliar os criativos», criada quando as imagens acabam de
 * carregar. Uma só tarefa aberta por pasta; devolve true se criou uma nova.
 */
export async function openReviewTask(build: BuildForTask): Promise<boolean> {
  const candidates = await CollectionBuildAsset.countDocuments({
    buildId: build._id,
    kind: "creative",
    state: "candidate",
    deletedAt: null,
  });
  if (!needsReview({ candidates, creativesOk: !!build.creativesOkAt, published: !!build.publishedAt })) return false;

  const id = String(build._id);
  const open = { workspaceId: build.workspaceId, ref: reviewTaskRef(id), deletedAt: null, status: { $ne: "done" as const } };
  if (await OperationTask.exists(open)) return false;
  const last = await OperationTask.findOne({
    workspaceId: build.workspaceId,
    status: "todo",
    storeId: build.storeId,
    deletedAt: null,
  })
    .sort({ position: -1 })
    .select("position")
    .lean();
  const r = await OperationTask.updateOne(
    open,
    {
      $setOnInsert: {
        storeId: build.storeId,
        title: `Avaliar os criativos: ${build.tag} ${build.title}`,
        description: [
          "As imagens já estão carregadas e falta escolher os criativos.",
          `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/montagem/${id}`,
          "Esta tarefa fecha sozinha quando os criativos forem marcados como OK.",
        ].join("\n"),
        status: "todo",
        number: await nextTaskNumber(build.workspaceId),
        position: (last?.position ?? 0) + 1,
        assigneeId: build.createdBy ?? null,
        source: "montagem",
      },
    },
    { upsert: true },
  );
  return r.upsertedCount > 0;
}

/** Fecha a tarefa automática da pasta (criativos OK, pasta publicada ou apagada). */
export async function closeReviewTask(workspaceId: string, buildId: string): Promise<void> {
  await OperationTask.updateMany(
    { workspaceId, ref: reviewTaskRef(buildId), deletedAt: null, status: { $ne: "done" } },
    { $set: { status: "done" } },
  );
}
