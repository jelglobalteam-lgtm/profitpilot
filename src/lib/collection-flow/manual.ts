import "server-only";
import type { CurrentUser } from "@/lib/auth";
import { approvableBuild } from "@/lib/collection-flow/access";
import { AgentJob } from "@/models/AgentJob";
import { CollectionBuild } from "@/models/CollectionBuild";

/**
 * Passa uma coleção do radar ou dos best sellers para o processo de sempre: importar, escolher criativos e marcar como
 * publicada à mão. Só quem pode aprovar o faz, porque a partir daqui deixa de haver sim final na app.
 */
export async function switchToManual(user: CurrentUser, buildId: string): Promise<void> {
  const b = await approvableBuild(user, buildId);
  if (b.publication || b.publishedAt) throw new Error("Esta coleção já teve o sim final: continua no separador «Publicar».");
  const now = new Date();
  const r = await CollectionBuild.updateOne(
    {
      _id: b._id, approvalFlow: true, publication: null, publishedAt: null,
      $or: [{ importRun: null }, { "importRun.until": null }, { "importRun.until": { $lt: now.toISOString() } }],
    },
    // As lojas voltam a ser as de sempre; no fluxo com aprovação só conta a principal.
    { $set: { approvalFlow: false, draftCheck: null, ...(b.importStoreIds.length ? {} : { importStoresChosen: false }) } },
  );
  if (!r.modifiedCount) throw new Error("Os rascunhos estão a ser criados. Espere que acabem e tente outra vez.");
  await AgentJob.updateMany({ buildId: b._id, status: { $in: ["em_fila", "a_trabalhar"] } }, { $set: { status: "cancelado", lockedUntil: null, finishedAt: now } });
}
