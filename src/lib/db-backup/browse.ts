/** Leitura dos registos de uma cópia no navegador: nome para a lista, procura e pedidos ao servidor. */
import { BSON, type Document } from "bson";

export type CopyRecord = { raw: Uint8Array<ArrayBuffer>; id: unknown; label: string; detail: string; text: string };

const NAME_FIELDS = ["title", "name", "orderNumber", "ref", "label", "subject", "campaignName", "description", "text", "number", "date", "day", "key"];
const HIDDEN = /encrypt|hash|token|secret|password/i;

const plain = (v: unknown): string =>
  v === null || v === undefined || typeof v === "object" ? (v instanceof Date ? v.toLocaleDateString("pt-PT") : "") : String(v);

export function toRecord(raw: Uint8Array<ArrayBuffer>): CopyRecord {
  const doc = BSON.deserialize(raw) as Document;
  const id = String(doc._id);
  const names = NAME_FIELDS.map((f) => plain(doc[f]).trim()).filter(Boolean);
  const when = doc.updatedAt instanceof Date ? doc.updatedAt : doc.createdAt instanceof Date ? doc.createdAt : null;
  const detail = [
    names[1]?.slice(0, 60),
    when && `alterado a ${when.toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon" })}`,
    doc.deletedAt && "já estava apagado",
  ].filter(Boolean).join(" · ");
  const text = Object.entries(doc)
    .filter(([k]) => !HIDDEN.test(k))
    .map(([, v]) => plain(v))
    .join(" ");
  return { raw, id: doc._id, label: names[0]?.slice(0, 80) || id, detail, text: fold(`${id} ${text}`) };
}

const fold = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

/** Todas as palavras têm de aparecer; acentos e maiúsculas não contam. */
export function searchRecords(records: CopyRecord[], query: string): CopyRecord[] {
  const words = fold(query).split(/\s+/).filter(Boolean);
  return words.length ? records.filter((r) => words.every((w) => r.text.includes(w))) : records;
}

/** Divide em pedidos que cabem no limite da Vercel (4,5 MB). */
export function inBatches<T>(list: T[], sizeOf: (x: T) => number, max = 3_000_000): T[][] {
  const out: T[][] = [];
  let size = 0;
  for (const x of list) {
    const n = sizeOf(x);
    if (!out.length || size + n > max) {
      out.push([]);
      size = 0;
    }
    out.at(-1)!.push(x);
    size += n;
  }
  return out;
}

export async function askRestore<T>(body: { action: string; backupId: string; collection: string; ids?: unknown[]; records?: Uint8Array[] }): Promise<T> {
  const r = await fetch("/api/copias/repor", {
    method: "POST",
    headers: { "Content-Type": "application/octet-stream" },
    body: BSON.serialize(body) as Uint8Array<ArrayBuffer>,
  });
  const j = (await r.json().catch(() => ({}))) as T & { error?: string };
  if (!r.ok) throw new Error(j.error ?? "Não foi possível concluir. Tente outra vez.");
  return j;
}
