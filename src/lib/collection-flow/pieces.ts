import "server-only";
import type mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { safeImageName, uploadImageToStore } from "@/lib/collection-build/assets";
import { MAX_IMAGE_BYTES } from "@/lib/collection-build/assets";
import { newSourceLink, refreshSources } from "@/lib/collection-build/service";
import { approvableBuild, mainStore } from "@/lib/collection-flow/access";
import { imageType } from "@/lib/collection-flow/image-core";
import { pieceSeal, sealOk } from "@/lib/collection-flow/seal";
import { BuildPiece, type BuildPieceDoc } from "@/models/BuildPiece";
import type { CollectionBuildDoc } from "@/models/CollectionBuild";

export const MAX_PHOTOS = 12;
export const MAX_BUILD_PIECES = 60;

/** O custo aceite, ou null se não houver ou se o registo não tiver sido feito por uma pessoa na app. */
export function acceptedCost(p: BuildPieceDoc): number | null {
  const q = p.quote;
  if (q?.status !== "aceite" || q.costEur == null || !(q.costEur > 0)) return null;
  return sealOk(pieceSeal({ id: String(p._id), costEur: q.costEur, at: q.at, by: String(q.by ?? "") }), q.seal) ? q.costEur : null;
}

type Product = { key: string; handle?: string | null; title?: string | null; imageUrl?: string | null; price?: number | null; prefix?: string | null };
const productsOf = (b: Pick<CollectionBuildDoc, "sources">, only?: "product") => b.sources.filter((s) => !only || s.kind === only).flatMap((s) => (s.products ?? []) as Product[]);

async function insert(b: Pick<CollectionBuildDoc, "_id" | "workspaceId">, products: Product[]): Promise<void> {
  if (!products.length) return;
  await BuildPiece.bulkWrite(
    products.map((p) => ({
      updateOne: {
        filter: { buildId: b._id, key: p.key },
        update: {
          $setOnInsert: {
            workspaceId: b.workspaceId, title: p.title ?? "", imageUrl: p.imageUrl ?? "", price: p.price ?? 0,
            link: `https://${p.key.split(":")[0]}${p.prefix ?? ""}/products/${p.handle ?? ""}`,
          },
        },
        upsert: true,
      },
    })),
  );
}

/** Lê as ligações e cria uma peça por cada produto colado diretamente. Os de uma coleção escolhem-se à mão. */
export async function syncPieces(buildId: string, workspaceId: string): Promise<{ errors: string[] }> {
  const b = await refreshSources(buildId, workspaceId);
  await insert(b as unknown as CollectionBuildDoc, productsOf(b as unknown as CollectionBuildDoc, "product"));
  return { errors: b.sources.map((s) => s.error).filter((e): e is string => !!e) };
}

export async function addPieces(user: CurrentUser, buildId: string, keys: string[]): Promise<void> {
  const b = await approvableBuild(user, buildId);
  const wanted = new Set(keys);
  const products = [...new Map(productsOf(b).filter((p) => wanted.has(p.key)).map((p) => [p.key, p])).values()];
  if (!products.length) throw new Error("Escolha pelo menos uma peça.");
  if ((await BuildPiece.countDocuments({ buildId: b._id })) + products.length > MAX_BUILD_PIECES) throw new Error(`No máximo ${MAX_BUILD_PIECES} peças por coleção.`);
  await insert(b, products);
}

/** Junta todas as peças de uma ligação. Se alguém já escolheu peças dela, fica só com essas. */
export async function addWholeSource(b: Pick<CollectionBuildDoc, "_id" | "workspaceId">, link: string): Promise<void> {
  const wanted = newSourceLink(link);
  const read = (await refreshSources(String(b._id), String(b.workspaceId))) as unknown as CollectionBuildDoc;
  const source = read.sources.find((s) => s.kind === wanted.kind && s.domain === wanted.domain && s.handle === wanted.handle);
  if (!source) throw new Error("A ligação da sugestão já não está nesta coleção. Importe na Montagem.");
  if (source.error) throw new Error(`Não deu para ler a loja de origem: ${source.error}`);
  const products = [...new Map(((source.products ?? []) as Product[]).map((p) => [p.key, p])).values()];
  if (!products.length) throw new Error("A ligação não tem produtos.");
  if (await BuildPiece.exists({ buildId: b._id, key: { $in: products.map((p) => p.key) } })) return;
  if ((await BuildPiece.countDocuments({ buildId: b._id })) + products.length > MAX_BUILD_PIECES) throw new Error(`A coleção tem ${products.length} peças e o máximo é ${MAX_BUILD_PIECES}. Escolha as que quer na Montagem.`);
  await insert(b, products);
}

async function pieceOf(user: CurrentUser, pieceId: string) {
  const p = /^[a-f0-9]{24}$/i.test(pieceId) ? await BuildPiece.findOne({ _id: pieceId, workspaceId: user.workspaceId }).lean() : null;
  if (!p) throw new Error("Peça não encontrada.");
  return { piece: p, build: await approvableBuild(user, String(p.buildId)) };
}

/** Aceita ou recusa a cotação. O custo aceite fica selado: é ele que decide o preço mínimo. */
export async function decideQuote(user: CurrentUser, pieceId: string, costEur: number | null): Promise<void> {
  const { piece, build } = await pieceOf(user, pieceId);
  if (build.publishedAt) throw new Error("A coleção já foi publicada.");
  if (costEur != null && !(costEur > 0 && costEur < 10_000)) throw new Error("Escreva o custo em euros.");
  const at = new Date();
  const by = { "quote.at": at, "quote.by": user.id, "quote.byName": user.name };
  const cost = costEur == null ? null : Math.round(costEur * 100) / 100;
  await BuildPiece.updateOne(
    { _id: piece._id },
    { $set: cost == null ? { ...by, "quote.status": "recusada", "quote.costEur": null, "quote.seal": "" } : { ...by, "quote.status": "aceite", "quote.costEur": cost, "quote.seal": pieceSeal({ id: String(piece._id), costEur: cost, at, by: user.id }) } },
  );
}

export async function removePiece(user: CurrentUser, pieceId: string): Promise<void> {
  const { piece, build } = await pieceOf(user, pieceId);
  if (build.importedAt || (build.importItems ?? []).length) throw new Error("Os rascunhos já começaram: esta peça já não se pode tirar.");
  await BuildPiece.deleteOne({ _id: piece._id });
}

/** Guarda uma fotografia do fornecedor nos Ficheiros da loja. */
export async function storePhoto(piece: Pick<BuildPieceDoc, "_id" | "buildId">, build: CollectionBuildDoc, file: { bytes: Buffer; name: string }): Promise<void> {
  if (file.bytes.length > MAX_IMAGE_BYTES) throw new Error("A imagem tem mais de 1 MB.");
  const type = imageType(file.bytes);
  if (!type) throw new Error("Só imagens JPG, PNG, WEBP ou GIF.");
  const full = `No máximo ${MAX_PHOTOS} fotografias por peça.`;
  const room = { _id: piece._id, [`photos.${MAX_PHOTOS - 1}`]: { $exists: false } };
  if (!(await BuildPiece.exists(room))) throw new Error(full);
  const name = safeImageName(`${build.tag}-fornecedor-${String(piece._id).slice(-6)}-${file.name}`, `${build.tag}-fornecedor-${String(piece._id).slice(-6)}`);
  const up = await uploadImageToStore((await mainStore(build)) as never, { bytes: file.bytes, filename: name, contentType: type });
  const r = await BuildPiece.updateOne(room, { $push: { photos: { ...up, name, contentType: type } } });
  if (!r.modifiedCount) throw new Error(full);
}

export async function addPhoto(user: CurrentUser, pieceId: string, file: { bytes: Buffer; name: string }): Promise<void> {
  const { piece, build } = await pieceOf(user, pieceId);
  await storePhoto(piece, build, file);
}

export async function removePhoto(user: CurrentUser, pieceId: string, photoId: string): Promise<void> {
  const { piece } = await pieceOf(user, pieceId);
  await BuildPiece.updateOne({ _id: piece._id }, { $pull: { photos: { _id: photoId as unknown as mongoose.Types.ObjectId } } });
}
