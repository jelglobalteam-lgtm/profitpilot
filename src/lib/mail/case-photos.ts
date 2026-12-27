import { createHash } from "node:crypto";
import { isPhotoAttachment, photoToJpeg } from "@/lib/mail/photos";
import { MailError, isSelectable, parseSource, structureSummary, withClient, type MailboxCred } from "@/lib/mail/imap-tools";

/**
 * Fotografias do email guardado em photosLink de um caso, lidas por IMAP e convertidas
 * para JPEG (incluindo HEIC), para o cartão do caso as mostrar sem abrir o webmail.
 * Só leitura: não marca o email como lido nem grava nada.
 */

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

/** Fotografias de um email da pasta já aberta. null se o email já lá não está. */
async function photosAt(c: PhotoClient, uid: number, maxPx: number): Promise<{ photos: CasePhoto[]; files: number } | null> {
  const msg = await c.fetchOne(String(uid), { uid: true, source: true, size: true }, { uid: true });
  if (!msg || !msg.source) return null;
  if ((msg.size ?? 0) > MAX_SOURCE_BYTES) throw new MailError("Email demasiado grande: ver no webmail.");
  const all = (await parseSource(msg.source)).attachments ?? [];
  const atts = all.map((a, i) => ({ a, i })).filter(({ a }) => isPhotoAttachment(a));
  const photos: CasePhoto[] = [];
  for (const { a, i } of atts.slice(0, MAX_CASE_PHOTOS)) {
    const type = (a.contentType || "").toLowerCase();
    const jpg = await photoToJpeg(a.content, { type, filename: a.filename, maxPx, quality: 80 });
    photos.push({
      index: i,
      name: a.filename || `fotografia-${i + 1}`,
      converted: Boolean(jpg) && type !== "image/jpeg",
      dataUrl: jpg ? `data:image/jpeg;base64,${jpg.data.toString("base64")}` : null,
      hash: createHash("sha1").update(a.content).digest("hex"),
    });
  }
  return { photos, files: all.filter((a) => a.contentType === "application/pdf").length };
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
 */
export async function readClientPhotos(cred: MailboxCred, link: { folder: string; uid: number } | null, from: string, opts: { all?: boolean; maxPx?: number; expected?: number } = {}): Promise<ClientPhotos> {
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
    const own = link ? await inFolder(link.folder, () => photosAt(c, link.uid, maxPx)).catch(() => null) : null;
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
    const before = photos.length;
    for (const e of emails.slice(0, MAX_CLIENT_EMAILS)) {
      if (photos.length >= MAX_CASE_PHOTOS || Date.now() - started > SEARCH_BUDGET_MS) break;
      const found = await inFolder(e.folder, () => photosAt(c, e.uid, maxPx)).catch(() => null);
      if (!found) continue;
      photos = [...photos, ...found.photos.map((p) => ({ ...p, older: true }))];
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
