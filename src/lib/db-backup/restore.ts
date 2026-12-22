import "server-only";
import mongoose, { mongo } from "mongoose";
import { PREFIX, PROOFS, isRestorable } from "@/lib/db-backup/policy";
import { readAll, type BackupStorage } from "@/lib/db-backup/storage";
import { hasProof, recordProof } from "@/lib/db-backup/write";
import { DbBackupRestore } from "@/models/DbBackup";

type Db = mongo.Db;
type Raw = Record<string, unknown> & { _id: mongo.ObjectId };
type Target = { db: Db; storage: BackupStorage; secret: string; backupId: string; collection: string };

/** Erro com uma frase para mostrar a quem está a repor. */
export class RestoreError extends Error {}

/** Mantém os tipos exatos (Decimal, Long, Int32), para o registo voltar igual ao que era. */
const read = (raw: Uint8Array) => mongo.BSON.deserialize(raw, { promoteValues: false, promoteLongs: false }) as Raw;

const SECRET_FIELD = /encrypt|hash|token|secret|password|cipher|mediaref/i;

function show(field: string, value: unknown): string {
  if (value === undefined || value === null || value === "") return "(vazio)";
  if (SECRET_FIELD.test(field)) return "(cifrado)";
  if (value instanceof Date) return value.toLocaleString("pt-PT", { timeZone: "Europe/Lisbon" });
  const text = typeof value === "string" ? value : mongo.BSON.EJSON.stringify(value as mongo.Document, { relaxed: true });
  return text.replace(/^"|"$/g, "").slice(0, 160);
}

const same = (a: unknown, b: unknown) =>
  Buffer.from(mongo.BSON.serialize({ v: a })).equals(Buffer.from(mongo.BSON.serialize({ v: b })));

/** Confirma que cada registo saiu mesmo desta cópia. */
async function verified(t: Target, raws: Uint8Array[]): Promise<Raw[]> {
  const file = await t.storage.read(`${PREFIX}${t.backupId}/${PROOFS}`);
  if (!file) throw new RestoreError("Esta cópia já não existe.");
  const all = JSON.parse((await readAll(file)).toString("utf8")) as Record<string, string>;
  const proofs = Buffer.from(all[t.collection] ?? "", "base64");
  if (!raws.every((r) => hasProof(proofs, recordProof(t.secret, t.backupId, t.collection, r)))) {
    throw new RestoreError("Este registo não corresponde ao que está na cópia. Nada foi alterado.");
  }
  return raws.map(read);
}

export type Comparison = {
  exists: boolean;
  changes: { field: string; copy: string; now: string }[];
};

/** O que mudaria ao repor um registo. Os campos cifrados só dizem que são diferentes. */
export async function compareRecord(t: Target, raw: Uint8Array): Promise<Comparison> {
  const [copy] = await verified(t, [raw]);
  const now = (await t.db.collection(t.collection).findOne({ _id: copy._id }, { promoteValues: false, promoteLongs: false })) as Raw | null;
  if (!now) return { exists: false, changes: [] };
  const changes = [...new Set([...Object.keys(copy), ...Object.keys(now)])]
    .filter((f) => !same(copy[f], now[f]))
    .map((f) => ({ field: f, copy: show(f, copy[f]), now: show(f, now[f]) }));
  return { exists: true, changes };
}

function assertRestorable(collection: string) {
  if (!isRestorable(collection)) {
    throw new RestoreError("Esta coleção só pode ser consultada aqui, para não repetir envios nem devolver acessos.");
  }
}

function friendly(e: unknown): never {
  if ((e as { code?: number })?.code === 11000) {
    throw new RestoreError("Já existe outro registo igual, criado depois da cópia. Nada foi substituído.");
  }
  throw e;
}

/** Repõe um registo tal como estava na cópia. O que lá estiver agora fica guardado antes de ser substituído. */
export async function restoreRecord(t: Target, raw: Uint8Array, userId: string): Promise<{ created: boolean }> {
  assertRestorable(t.collection);
  const [copy] = await verified(t, [raw]);
  const col = t.db.collection(t.collection);
  const previous = (await col.findOne({ _id: copy._id }, { raw: true })) as unknown as Buffer | null;
  await DbBackupRestore.create({
    userId: new mongoose.Types.ObjectId(userId),
    backupId: t.backupId,
    collectionName: t.collection,
    recordIds: [String(copy._id)],
    previous: previous ? Buffer.from(previous) : null,
  });
  await col.replaceOne({ _id: copy._id }, copy, { upsert: true }).catch(friendly);
  return { created: !previous };
}

/** Dos registos da cópia, quais já não existem na base. */
export async function missingIds(t: Pick<Target, "db" | "collection">, ids: unknown[]): Promise<string[]> {
  const found = await t.db.collection(t.collection).find({ _id: { $in: ids as mongo.ObjectId[] } }).project({ _id: 1 }).toArray();
  const have = new Set(found.map((d) => String(d._id)));
  return ids.map(String).filter((id) => !have.has(id));
}

/** Volta a criar os registos que já não existem. Nunca altera os que existem. */
export async function restoreMissing(t: Target, raws: Uint8Array[], userId: string): Promise<{ created: number; skipped: number }> {
  assertRestorable(t.collection);
  const docs = await verified(t, raws);
  if (docs.length === 0) return { created: 0, skipped: 0 };
  await DbBackupRestore.create({
    userId: new mongoose.Types.ObjectId(userId),
    backupId: t.backupId,
    collectionName: t.collection,
    recordIds: docs.map((d) => String(d._id)),
  });
  let created = 0;
  try {
    created = (await t.db.collection(t.collection).insertMany(docs, { ordered: false })).insertedCount;
  } catch (e) {
    // Os repetidos ficam como estão; qualquer outro erro é um erro a sério.
    const err = e as mongo.MongoBulkWriteError;
    const errors = [err.writeErrors ?? []].flat();
    if (!errors.length || errors.some((w) => w.code !== 11000)) throw e;
    created = err.insertedCount;
  }
  return { created, skipped: docs.length - created };
}
