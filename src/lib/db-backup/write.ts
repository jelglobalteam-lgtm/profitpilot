import "server-only";
import { constants, createCipheriv, createHmac, hkdfSync, publicEncrypt, randomBytes, timingSafeEqual } from "node:crypto";
import { PassThrough, Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { mongo } from "mongoose";
import { fileContext, type BackupManifest, type RecoveryKey } from "@/lib/db-backup/format";
import { MANIFEST, PREFIX, PROOFS, backupIdFor, filesToPrune, isBackedUp } from "@/lib/db-backup/policy";
import { readAll, type BackupStorage } from "@/lib/db-backup/storage";

type Db = mongo.Db;

/** Acima disto o ficheiro segue aos bocados, sem ficar inteiro na memória. */
const STREAM_ABOVE = 20_000_000;
const PROOF_BYTES = 16;

/**
 * Prova de que um registo saiu de uma cópia feita por esta app. Sem ela, a página de repor aceitava
 * qualquer registo inventado que lhe mandassem.
 */
export function recordProof(secret: string, backupId: string, collection: string, record: Uint8Array): Buffer {
  const key = Buffer.from(hkdfSync("sha256", Buffer.from(secret, "base64"), "", "profitpilot-copias-registos", 32));
  return createHmac("sha256", key).update(`${fileContext(backupId, collection)}\0`).update(record).digest().subarray(0, PROOF_BYTES);
}

export function hasProof(proofs: Buffer, proof: Buffer): boolean {
  let found = false;
  for (let i = 0; i + PROOF_BYTES <= proofs.length; i += PROOF_BYTES) {
    if (timingSafeEqual(proofs.subarray(i, i + PROOF_BYTES), proof)) found = true;
  }
  return found;
}

/** Coleções a copiar, das mais pequenas para as maiores: se o tempo acabar, o essencial já foi guardado. */
async function collectionsBySize(db: Db): Promise<{ name: string; bytes: number }[]> {
  const infos = await db.listCollections({ type: "collection" }, { nameOnly: false }).toArray();
  const names = infos.map((c) => c.name).filter(isBackedUp);
  const sized: { name: string; bytes: number }[] = [];
  for (const name of names) {
    const [s] = await db.collection(name).aggregate([{ $collStats: { storageStats: {} } }]).toArray();
    sized.push({ name, bytes: Number(s?.storageStats?.size ?? 0) });
  }
  return sized.sort((a, b) => a.bytes - b.bytes || a.name.localeCompare(b.name));
}

/**
 * Faz uma cópia completa. O manifesto é o último ficheiro a ser escrito, depois de tudo conferido:
 * uma cópia sem manifesto não conta. Só depois disso se apagam as antigas.
 */
export async function writeBackup(opts: {
  db: Db;
  storage: BackupStorage;
  recovery: RecoveryKey;
  /** ENCRYPTION_KEY da app. */
  secret: string;
  now?: Date;
}): Promise<BackupManifest> {
  const { db, storage, recovery, secret } = opts;
  const now = opts.now ?? new Date();
  const id = backupIdFor(now);
  const key = randomBytes(32);
  const manifest: BackupManifest = {
    version: 1,
    id,
    createdAt: now.toISOString(),
    wrappedKey: publicEncrypt(
      {
        key: Buffer.from(recovery.publicKey, "base64"),
        format: "der",
        type: "spki",
        padding: constants.RSA_PKCS1_OAEP_PADDING,
        oaepHash: "sha256",
      } as Parameters<typeof publicEncrypt>[0],
      key,
    ).toString("base64"),
    privateKeyBox: { iv: recovery.privateKeyBox.iv, data: recovery.privateKeyBox.data },
    collections: [],
  };
  const proofs: Record<string, string> = {};

  for (const { name, bytes: expected } of await collectionsBySize(db)) {
    const col = db.collection(name);
    const iv = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, iv).setAAD(Buffer.from(fileContext(id, name)));
    const recordProofs: Buffer[] = [];
    let bytes = 0;
    let size = 0;

    async function* records() {
      for await (const raw of col.find({}, { raw: true, batchSize: 200 }).sort({ _id: 1 })) {
        const record = Buffer.from(raw as unknown as Buffer);
        recordProofs.push(recordProof(secret, id, name, record));
        bytes += record.length;
        yield record;
      }
    }
    // O selo do AES-GCM vai no fim do ficheiro, como o navegador o espera.
    async function* sealed(source: AsyncIterable<Buffer>) {
      for await (const chunk of source) {
        const out = cipher.update(chunk);
        size += out.length;
        yield out;
      }
      const end = Buffer.concat([cipher.final(), cipher.getAuthTag()]);
      size += end.length;
      yield end;
    }

    const path = `${PREFIX}${id}/${name}`;
    const out = new PassThrough();
    const work = pipeline(Readable.from(records()), createGzip(), sealed, out);
    if (expected > STREAM_ABOVE) {
      await Promise.all([work, storage.write(path, out)]);
    } else {
      const [, body] = await Promise.all([work, out.toArray().then((chunks) => Buffer.concat(chunks as Buffer[]))]);
      await storage.write(path, body);
      const saved = await storage.read(path);
      if (!saved || !(await readAll(saved)).equals(body)) throw new Error(`A coleção ${name} não ficou bem guardada.`);
    }

    manifest.collections.push({
      name,
      count: recordProofs.length,
      bytes,
      size,
      iv: iv.toString("base64"),
      indexes: (await col.indexes()) as Record<string, unknown>[],
    });
    proofs[name] = Buffer.concat(recordProofs).toString("base64");
  }

  await storage.write(`${PREFIX}${id}/${PROOFS}`, Buffer.from(JSON.stringify(proofs)));
  const stored = new Map((await storage.list(`${PREFIX}${id}/`)).map((f) => [f.path, f.size]));
  for (const c of manifest.collections) {
    if (stored.get(`${PREFIX}${id}/${c.name}`) !== c.size) throw new Error(`A coleção ${c.name} não ficou inteira.`);
  }
  await storage.write(`${PREFIX}${id}/${MANIFEST}`, Buffer.from(JSON.stringify(manifest)));

  await storage.remove(filesToPrune(await storage.list(PREFIX), now));
  return manifest;
}
