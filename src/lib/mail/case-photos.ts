import { createHash } from "node:crypto";
import type { MessageStructureObject } from "imapflow";
import { MIN_PHOTO_BYTES, isHeic, isPhotoAttachment, photoToJpeg } from "@/lib/mail/photos";
import { loadFile, openMessage } from "@/lib/mail/message-parts";
import { MailError, isSelectable, structureSummary, withClient, type MailboxCred } from "@/lib/mail/imap-tools";

/**
 * Fotografias do email guardado em photosLink de um caso, lidas por IMAP e convertidas
 * para JPEG (incluindo HEIC), para o cartão do caso as mostrar sem abrir o webmail.
 * Só leitura: não marca o email como lido nem grava nada.
 */

/** Acima disto o email lê-se por partes, uma fotografia de cada vez (ver message-parts.ts). */
const MAX_SOURCE_BYTES = 25 * 1024 * 1024;
export const MAX_CASE_PHOTOS = 10;

/** https://mail.hostinger.com/<n>/mailboxes/<pasta codificada>/<uid> → { folder, uid }. */
export function parsePhotosLink(url: string | null | undefined): { folder: string; uid: number } | null {
  if (!url) return null;
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  if (u.protocol !== "https:" || !/(^|\.)hostinger\.com$/i.test(u.hostname)) return null;
  const m = u.pathname.match(/\/mailboxes\/([^/]+)\/(\d+)\/?$/);
  if (!m) return null;
  let folder: string;
  try {
    folder = decodeURIComponent(m[1]);
  } catch {
    return null;
  }
  const uid = Number(m[2]);
  if (!folder || !Number.isSafeInteger(uid) || uid <= 0) return null;
  return { folder, uid };
}

/** hash: impressão digital do anexo original. Reconhece a mesma fotografia mesmo que o email mude de pasta. */
export type CasePhoto = { index: number; name: string; converted: boolean; dataUrl: string | null; hash: string };
type PhotoClient = Parameters<Parameters<typeof withClient>[1]>[0];

/** Quantas se convertem ao mesmo tempo: mais do que isto só gasta memória. */
const CONVERT_AT_ONCE = 3;

type RawPhoto = { index: number; filename?: string; type: string; content: Buffer };

async function toCasePhoto(raw: RawPhoto, maxPx: number, fast = false): Promise<CasePhoto> {
  const jpg = await photoToJpeg(raw.content, { type: raw.type, filename: raw.filename, maxPx, quality: 80, fast });
  return {
    index: raw.index,
    name: raw.filename || `fotografia-${raw.index + 1}`,
    converted: Boolean(jpg) && raw.type !== "image/jpeg",
    dataUrl: jpg ? `data:image/jpeg;base64,${jpg.data.toString("base64")}` : null,
    hash: createHash("sha1").update(raw.content).digest("hex"),
  };
}

/** Faz `limit` de cada vez e devolve pela ordem de entrada. */
export async function mapLimit<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  const worker = async () => {
    for (let i = next++; i < items.length; i = next++) out[i] = await fn(items[i]);
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/** Fotografias de um email da pasta já aberta. null se o email já lá não está. */
async function photosAt(c: PhotoClient, uid: number, maxPx: number, fast = false): Promise<{ photos: CasePhoto[]; files: number } | null> {
  const meta = await c.fetchOne(String(uid), { uid: true, size: true, bodyStructure: true }, { uid: true });
  const opened = meta ? await openMessage(c, meta, MAX_SOURCE_BYTES) : null;
  if (!opened) return null;
  const all = opened.files;
  const files = all.filter((a) => a.contentType === "application/pdf").length;
  if (all.some((a) => a.part)) {
    const photos: CasePhoto[] = [];
    for (const [index, a] of all.entries()) {
      if (photos.length >= MAX_CASE_PHOTOS) break;
      // Antes de descarregar só se sabe o tamanho codificado: o corte certo faz-se depois, como em streamEmailPhotos.
      if (!isPhotoAttachment({ ...a, size: a.encodedSize ?? a.size })) continue;
      const content = await loadFile(c, uid, a);
      if (!content) throw new MailError("Não foi possível descarregar uma das fotografias do email.");
      if (content.length < MIN_PHOTO_BYTES) continue;
      photos.push(await toCasePhoto({ index, filename: a.filename, type: (a.contentType || "").toLowerCase(), content }, maxPx, fast));
    }
    return { photos, files };
  }
  const raw = all
    .map((a, index) => ({ a, index }))
    .filter(({ a }) => isPhotoAttachment(a))
    .slice(0, MAX_CASE_PHOTOS)
    .map(({ a, index }): RawPhoto => ({ index, filename: a.filename, type: (a.contentType || "").toLowerCase(), content: a.content }));
  // As HEIC abrem-se uma a uma: ocupam muita memória e o descodificador não anda mais depressa com várias.
  const atOnce = raw.some((r) => isHeic(r.type, r.filename, r.content)) ? 1 : CONVERT_AT_ONCE;
  const photos = await mapLimit(raw, atOnce, (r) => toCasePhoto(r, maxPx, fast));
  return { photos, files };
}

export type PhotoPart = { part: string; /** Lugar entre todos os anexos, como em parseSource. */ index: number; filename?: string; type: string };

const TYPE_BY_EXT: Record<string, string> = { jpg: "image/jpeg", jpeg: "image/jpeg", jpe: "image/jpeg", jfif: "image/jpeg", png: "image/png", webp: "image/webp", gif: "image/gif", avif: "image/avif", tif: "image/tiff", tiff: "image/tiff", bmp: "image/bmp", pdf: "application/pdf" };

/** Há programas de email que mandam «IMG.jpg» como ficheiro sem tipo: vale o nome, como em parseSource. */
function realType(type: string, filename?: string): string {
  if (type && type !== "application/octet-stream") return type;
  return TYPE_BY_EXT[/\.([a-z]+)$/i.exec(filename?.trim() ?? "")?.[1].toLowerCase() ?? ""] ?? type;
}

/**
 * As partes do email que são fotografias, pela ordem do email, e quantos PDF traz.
 * whole: traz outro email aberto no texto, cujas fotografias só se apanham lendo o email inteiro.
 */
export function photoParts(root: MessageStructureObject | undefined): { parts: PhotoPart[]; pdfs: number; whole: boolean } {
  const parts: PhotoPart[] = [];
  let pdfs = 0;
  let index = 0;
  let whole = false;
  const walk = (n: MessageStructureObject) => {
    const filename = n.dispositionParameters?.filename || n.parameters?.name;
    const type = realType((n.type || "").toLowerCase(), filename);
    const disposition = (n.disposition || "").toLowerCase();
    if (type === "message/rfc822") {
      // Reencaminhado em anexo é outro email: as fotografias dele não contam, como em parseSource.
      if (disposition === "inline") whole = true;
      index++;
      return;
    }
    if (n.childNodes?.length) return n.childNodes.forEach(walk);
    if (/^text\/(plain|html)$/.test(type) && disposition !== "attachment") return;
    const at = index++;
    if (type === "application/pdf") pdfs++;
    if (!n.part || !(type.startsWith("image/") || isHeic(type, filename))) return;
    // O tamanho aqui é o codificado (base64 ocupa mais um terço): o corte certo faz-se depois de descarregar.
    if ((n.size ?? 0) >= MIN_PHOTO_BYTES) parts.push({ part: n.part, index: at, filename, type });
  };
  if (root) walk(root);
  return { parts, pdfs, whole };
}

/**
 * As fotografias de um email, entregues uma a uma assim que ficam prontas: descarrega só as fotografias (não o email
 * inteiro) e converte uma enquanto vem a seguinte. Devolve o número de PDF. Só leitura.
 */
export async function streamEmailPhotos(
  cred: MailboxCred,
  folder: string,
  uid: number,
  onPhoto: (p: CasePhoto) => void,
  opts: { maxPx?: number; signal?: AbortSignal } = {},
): Promise<{ pdfs: number }> {
  const maxPx = opts.maxPx ?? 1600;
  return withClient(cred, async (c) => {
    const lock = await c.getMailboxLock(folder, { readOnly: true });
    try {
      const gone = () => new MailError("O email das fotografias já não está nesta pasta (foi movido?). Use a ligação do webmail.");
      const msg = await c.fetchOne(String(uid), { uid: true, bodyStructure: true }, { uid: true });
      if (!msg) throw gone();
      const { parts, pdfs, whole } = photoParts(msg.bodyStructure);
      if (whole || !msg.bodyStructure?.childNodes?.length) {
        // Email de uma só parte, ou com outro aberto dentro (raros): lê-se inteiro, como antes.
        const found = await photosAt(c, uid, maxPx, true);
        if (!found) throw gone();
        found.photos.forEach(onPhoto);
        return { pdfs: found.files };
      }
      const converting: Promise<void>[] = [];
      let failed: unknown;
      let sent = Promise.resolve();
      let found = 0;
      try {
        for (const p of parts) {
          if (found >= MAX_CASE_PHOTOS || failed || opts.signal?.aborted) break;
          const content = (await c.downloadMany(String(uid), [p.part], { uid: true }))[p.part]?.content;
          if (!content) throw new MailError("Não foi possível descarregar uma das fotografias do email.");
          if (content.length < MIN_PHOTO_BYTES) continue;
          found++;
          const ready = toCasePhoto({ index: p.index, filename: p.filename, type: p.type, content }, maxPx, true);
          // Entregam-se pela ordem do email, mesmo que uma mais pequena acabe primeiro.
          sent = Promise.all([ready, sent]).then(([photo]) => onPhoto(photo));
          sent.catch((e) => (failed ??= e));
          converting.push(sent);
          const atOnce = isHeic(p.type, p.filename, content) ? 1 : CONVERT_AT_ONCE;
          if (converting.length >= atOnce) await converting[converting.length - atOnce].catch(() => {});
        }
      } finally {
        // Se uma descarga falhar, as que já vieram entregam-se na mesma.
        await sent.catch(() => {});
      }
      if (failed) throw failed;
      return { pdfs };
    } finally {
      lock.release();
    }
  });
}

export async function readEmailPhotos(cred: MailboxCred, folder: string, uid: number, maxPx = 1600): Promise<CasePhoto[]> {
  return withClient(cred, async (c) => {
    const lock = await c.getMailboxLock(folder, { readOnly: true });
    try {
      const found = await photosAt(c, uid, maxPx);
      if (!found) throw new MailError("O email das fotografias já não está nesta pasta (foi movido?). Use a ligação do webmail.");
      return found.photos;
    } finally {
      lock.release();
    }
  });
}

const MAX_CLIENT_EMAILS = 6;
const SEARCH_BUDGET_MS = 30_000;

export type ClientPhotos = {
  photos: (CasePhoto & { older?: boolean })[];
  /** Vieram (também) de outros emails do mesmo cliente. */
  fromOthers: boolean;
  /** PDF que o cliente juntou: a app não os mostra. */
  pdfs: number;
};

/**
 * Fotografias para comparar com o anúncio: as do email do caso e, se esse não tiver nenhuma (o último email traz muitas
 * vezes só um PDF ou texto), se trouxer menos do que as que o caso diz ter (expected) ou com all, as dos outros emails do mesmo cliente, dos mais recentes para os mais antigos.
 * Com skipOwn, o email do caso já foi lido por quem chama (streamEmailPhotos): vêm só as dos outros.
 */
export async function readClientPhotos(cred: MailboxCred, link: { folder: string; uid: number } | null, from: string, opts: { all?: boolean; maxPx?: number; expected?: number; skipOwn?: boolean; fast?: boolean } = {}): Promise<ClientPhotos> {
  const maxPx = opts.maxPx ?? 1200;
  const sender = from.trim().toLowerCase();
  return withClient(cred, async (c) => {
    const inFolder = async <T,>(folder: string, fn: () => Promise<T>): Promise<T> => {
      const lock = await c.getMailboxLock(folder, { readOnly: true });
      try {
        return await fn();
      } finally {
        lock.release();
      }
    };
    // O email pode ter mudado de pasta depois de a ligação ser gravada: procura-se pelo remetente.
    const own = link && !opts.skipOwn ? await inFolder(link.folder, () => photosAt(c, link.uid, maxPx, opts.fast)).catch(() => null) : null;
    let photos: ClientPhotos["photos"] = own?.photos ?? [];
    let pdfs = own?.files ?? 0;
    if ((photos.length && photos.length >= (opts.expected ?? 0) && !opts.all) || !sender.includes("@")) return { photos, fromOthers: false, pdfs };

    const started = Date.now();
    const emails: { folder: string; uid: number; at: number }[] = [];
    const folders = (await c.list()).filter((f) => isSelectable(f) && !["\\Drafts", "\\Trash", "\\Junk", "\\Sent"].includes(f.specialUse ?? ""));
    for (const f of folders) {
      if (Date.now() - started > SEARCH_BUDGET_MS) break;
      await inFolder(f.path, async () => {
        const uids = (await c.search({ from: sender }, { uid: true })) || [];
        if (!uids.length) return;
        for (const m of await c.fetchAll(uids, { uid: true, internalDate: true, envelope: true, bodyStructure: true }, { uid: true })) {
          // A pesquisa do servidor apanha partes de endereços: só conta o remetente exato.
          if ((m.envelope?.from?.[0]?.address ?? "").toLowerCase() !== sender || !structureSummary(m.bodyStructure).files) continue;
          if (link && f.path === link.folder && m.uid === link.uid) continue;
          emails.push({ folder: f.path, uid: m.uid, at: m.internalDate ? new Date(m.internalDate).getTime() : 0 });
        }
      });
    }
    emails.sort((a, b) => b.at - a.at);
    photos = uniquePhotos(photos);
    const before = photos.length;
    for (const e of emails.slice(0, MAX_CLIENT_EMAILS)) {
      if (photos.length >= MAX_CASE_PHOTOS || Date.now() - started > SEARCH_BUDGET_MS) break;
      const found = await inFolder(e.folder, () => photosAt(c, e.uid, maxPx, opts.fast)).catch(() => null);
      if (!found) continue;
      // Sem repetidas antes de contar: o ecrã (skipOwn) e a disputa têm de chegar às mesmas fotografias.
      photos = uniquePhotos([...photos, ...found.photos.map((p) => ({ ...p, older: true }))]);
      if (!own) pdfs += found.files;
    }
    photos = uniquePhotos(photos).slice(0, MAX_CASE_PHOTOS);
    return { photos, fromOthers: photos.length > before, pdfs };
  });
}

/** A mesma fotografia mandada duas vezes conta uma. */
export function uniquePhotos<T extends { hash: string }>(photos: T[]): T[] {
  const seen = new Set<string>();
  return photos.filter((p) => !seen.has(p.hash) && seen.add(p.hash));
}
