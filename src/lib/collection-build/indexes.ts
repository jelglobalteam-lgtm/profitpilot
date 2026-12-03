import "server-only";
import { connectToDatabase } from "@/lib/db";
import { CollectionBuild } from "@/models/CollectionBuild";

/** Índice antigo que obrigava a etiqueta a ser única; agora várias pastas podem ter a mesma. */
const TAG_INDEX = "workspaceId_1_tag_1";

let ensured = false;

/** Troca o índice único da etiqueta por um normal (uma vez por arranque). */
export async function ensureCollectionBuildIndexes(): Promise<void> {
  if (ensured) return;
  await connectToDatabase();
  const coll = CollectionBuild.collection;
  try {
    const indexes = await coll.indexes();
    const old = indexes.find((idx) => idx.name === TAG_INDEX);
    if (old?.unique) await coll.dropIndex(TAG_INDEX);
    if (!old || old.unique) await coll.createIndex({ workspaceId: 1, tag: 1 }, { name: TAG_INDEX });
  } catch {
    /* já trocado ou sem permissões: a criação mostra o erro se ainda houver duplicado */
  }
  ensured = true;
}
