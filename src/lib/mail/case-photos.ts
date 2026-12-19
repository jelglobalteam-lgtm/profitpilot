import { isPhotoAttachment, photoToJpeg } from "@/lib/mail/photos";
import { MailError, parseSource, withClient, type MailboxCred } from "@/lib/mail/imap-tools";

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

export type CasePhoto = { index: number; name: string; converted: boolean; dataUrl: string | null };

export async function readEmailPhotos(
  cred: MailboxCred,
  folder: string,
  uid: number,
  maxPx = 1600,
): Promise<CasePhoto[]> {
  return withClient(cred, async (c) => {
    const lock = await c.getMailboxLock(folder, { readOnly: true });
    try {
      const msg = await c.fetchOne(String(uid), { uid: true, source: true, size: true }, { uid: true });
      if (!msg || !msg.source) {
        throw new MailError("O email das fotografias já não está nesta pasta (foi movido?). Use a ligação do webmail.");
      }
      if ((msg.size ?? 0) > MAX_SOURCE_BYTES) throw new MailError("Email demasiado grande: ver no webmail.");
      const parsed = await parseSource(msg.source);
      const atts = (parsed.attachments ?? [])
        .map((a, i) => ({ a, i }))
        .filter(({ a }) => isPhotoAttachment(a))
        .slice(0, MAX_CASE_PHOTOS);
      const out: CasePhoto[] = [];
      for (const { a, i } of atts) {
        const type = (a.contentType || "").toLowerCase();
        const jpg = await photoToJpeg(a.content, { type, filename: a.filename, maxPx, quality: 80 });
        out.push({
          index: i,
          name: a.filename || `fotografia-${i + 1}`,
          converted: Boolean(jpg) && type !== "image/jpeg",
          dataUrl: jpg ? `data:image/jpeg;base64,${jpg.data.toString("base64")}` : null,
        });
      }
      return out;
    } finally {
      lock.release();
    }
  });
}
