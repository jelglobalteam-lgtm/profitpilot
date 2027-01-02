/** Fotografias de um caso no ecrã: o que o servidor manda linha a linha e como se juntam. Funções puras. */

export type EmailPhoto = { index: number; name: string; converted: boolean; dataUrl: string | null; hash: string };
/** Uma linha por fotografia; a última diz que acabou, ou o que falhou. */
export type PhotoLine = { photo: EmailPhoto } | { done: true; pdfs: number } | { error: string };
export type EmailPhotosState = { photos: EmailPhoto[]; done: boolean; pdfs: number; error: string; /** A caixa de email deixou de responder a tempo. */ slow?: boolean };

export const MAX_SHOWN_PHOTOS = 10;
export const PHOTOS_LOADING: EmailPhotosState = { photos: [], done: false, pdfs: 0, error: "" };

export function applyLine(s: EmailPhotosState, line: PhotoLine): EmailPhotosState {
  if ("photo" in line) return { ...s, photos: [...s.photos, line.photo] };
  if ("error" in line) return { ...s, done: true, error: line.error };
  return { ...s, done: true, pdfs: line.pdfs };
}

/** Separa as linhas completas do que ainda vem a meio. */
export function takeLines(buffer: string): { lines: PhotoLine[]; rest: string } {
  const parts = buffer.split("\n");
  const rest = parts.pop() ?? "";
  return { lines: parts.filter((l) => l.trim()).map((l) => JSON.parse(l) as PhotoLine), rest };
}

/** O email do caso não chega: falhou, não traz nenhuma, ou traz menos do que as que o caso diz ter. */
export function needsOtherEmails(own: EmailPhotosState, expected: number): boolean {
  // Uma caixa que não responde também não responde à segunda: diz-se logo, em vez de esperar outra vez.
  return own.done && !own.slow && (!!own.error || !own.photos.length || own.photos.length < Math.min(expected, MAX_SHOWN_PHOTOS));
}

export type ShownPhoto = { id: string; name: string; src: string; older?: boolean };
export type ClientMail = { photos: ShownPhoto[]; unreadable: number; fromOthers: boolean; pdfs: number };

/** As do email do caso primeiro; a mesma fotografia mandada duas vezes conta uma. */
export function mergePhotos(own: EmailPhotosState, others?: ClientMail, ownRead = !own.error): ClientMail {
  const mine = own.photos.flatMap((p) => (p.dataUrl ? [{ id: p.hash, name: p.name, src: p.dataUrl }] : []));
  const seen = new Set<string>();
  // As que não abriram também contam para o limite, como no servidor: a disputa procura exatamente estas.
  const closed = own.photos.length - mine.length;
  const unreadable = ownRead || !others ? closed + (others?.unreadable ?? 0) : others.unreadable;
  const photos = [...mine, ...(others?.photos ?? [])].filter((p) => !seen.has(p.id) && seen.add(p.id)).slice(0, Math.max(0, MAX_SHOWN_PHOTOS - unreadable));
  return {
    photos,
    unreadable,
    fromOthers: photos.some((p) => (p as ShownPhoto).older),
    // Os PDF contam-se no email do caso; só se ele não se leu contam os dos outros.
    pdfs: ownRead ? own.pdfs : (others?.pdfs ?? 0),
  };
}

/** A imagem do site à medida do ecrã: a original pode ter vários MB. */
export function sizedSiteImage(url: string, width: number): string {
  try {
    const u = new URL(url);
    if (u.hostname !== "cdn.shopify.com") return url;
    u.searchParams.set("width", String(width));
    return u.toString();
  } catch {
    return url;
  }
}
