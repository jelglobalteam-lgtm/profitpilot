import "server-only";
import { Readable } from "node:stream";
import { del, get, list, put } from "@vercel/blob";
import type { StoredFile } from "@/lib/db-backup/policy";

export type BackupStorage = {
  write(path: string, body: Buffer | Readable): Promise<void>;
  /** null se o ficheiro não existir. */
  read(path: string): Promise<ReadableStream<Uint8Array> | null>;
  list(prefix: string): Promise<StoredFile[]>;
  remove(paths: string[]): Promise<void>;
};

/** O armazém existe e está ligado ao projeto (a Vercel põe estas variáveis sozinha). */
export function storageReady(): boolean {
  return Boolean(process.env.BLOB_STORE_ID || process.env.BLOB_READ_WRITE_TOKEN);
}

/** Armazém privado da Vercel: sem autenticação da app, o endereço de um ficheiro não abre nada. */
export const blobStorage: BackupStorage = {
  async write(path, body) {
    await put(path, body, {
      access: "private",
      contentType: "application/octet-stream",
      multipart: body instanceof Readable,
    });
  },
  async read(path) {
    const r = await get(path, { access: "private", useCache: false });
    return r?.statusCode === 200 ? r.stream : null;
  },
  async list(prefix) {
    const files: StoredFile[] = [];
    let cursor: string | undefined;
    do {
      const page = await list({ prefix, cursor });
      files.push(...page.blobs.map((b) => ({ path: b.pathname, size: b.size, uploadedAt: new Date(b.uploadedAt) })));
      cursor = page.hasMore ? page.cursor : undefined;
    } while (cursor);
    return files;
  },
  async remove(paths) {
    for (let i = 0; i < paths.length; i += 100) await del(paths.slice(i, i + 100));
  },
};

export async function readAll(stream: ReadableStream<Uint8Array>): Promise<Buffer> {
  return Buffer.from(await new Response(stream as ReadableStream<Uint8Array<ArrayBuffer>>).arrayBuffer());
}
