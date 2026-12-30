/**
 * Fotografias anexadas pelos clientes: reconhecer e converter para JPEG.
 *
 * Os iPhones enviam muitas vezes as fotografias em HEIC/HEIF. Os browsers (fora do Safari)
 * não as mostram e o sharp que vem com a app só lê AVIF dentro do formato HEIF (o HEVC não
 * vem incluído). Por isso o HEIC é descodificado com o libheif em WebAssembly (heic-decode)
 * e só depois passa pelo sharp para reduzir e gravar em JPEG.
 */

/** Abaixo disto, uma imagem é logótipo ou ícone de assinatura, não fotografia. */
export const MIN_PHOTO_BYTES = 15_000;

const HEIC_TYPES = new Set([
  "image/heic",
  "image/heif",
  "image/heic-sequence",
  "image/heif-sequence",
]);
const HEIC_EXT = /\.(heic|heif|hif)$/i;
/** Marcas ISO-BMFF ("ftyp") usadas pelo HEIC/HEIF com HEVC. */
const HEIC_BRANDS = new Set(["heic", "heix", "hevc", "hevx", "heim", "heis", "hevm", "hevs", "mif1", "msf1"]);

type AttachmentLike = { contentType?: string | null; filename?: string | null; size?: number | null };

/** HEIC/HEIF pelo tipo, pelo nome do ficheiro ou pelos primeiros bytes. */
export function isHeic(type: string | null | undefined, filename?: string | null, buf?: Uint8Array | null): boolean {
  const t = (type || "").toLowerCase().split(";")[0].trim();
  if (HEIC_TYPES.has(t)) return true;
  if (filename && HEIC_EXT.test(filename.trim())) return true;
  if (buf && buf.length >= 12) {
    const box = String.fromCharCode(buf[4], buf[5], buf[6], buf[7]);
    const brand = String.fromCharCode(buf[8], buf[9], buf[10], buf[11]).toLowerCase();
    if (box === "ftyp" && HEIC_BRANDS.has(brand)) return true;
  }
  return false;
}

/**
 * Anexo de imagem que conta como fotografia: qualquer image/* com tamanho de fotografia,
 * e também HEIC que o programa de email enviou como application/octet-stream.
 */
export function isPhotoAttachment(a: AttachmentLike): boolean {
  const t = (a.contentType || "").toLowerCase();
  const isImage = t.startsWith("image/") || isHeic(t, a.filename);
  return isImage && (a.size ?? 0) >= MIN_PHOTO_BYTES;
}

export type JpegResult = { data: Buffer; mimeType: "image/jpeg"; width: number; height: number };

async function decodeHeic(buf: Buffer): Promise<{ width: number; height: number; data: Uint8ClampedArray }> {
  const decode = (await import("heic-decode")).default;
  return decode({ buffer: buf });
}

/**
 * Converte uma fotografia (JPEG, PNG, WebP, GIF, AVIF, TIFF ou HEIC) para JPEG, rodada
 * segundo a orientação e reduzida para caber em maxPx × maxPx. Devolve null se não der.
 */
export async function photoToJpeg(
  buf: Buffer,
  opts: {
    type?: string | null;
    filename?: string | null;
    maxPx?: number;
    quality?: number;
    /** Para o ecrã: grava cerca de três vezes mais depressa, com a mesma qualidade e um ficheiro um pouco maior. */
    fast?: boolean;
  } = {},
): Promise<JpegResult | null> {
  const maxPx = opts.maxPx ?? 1280;
  const quality = opts.quality ?? 78;
  const sharp = (await import("sharp")).default;
  const finish = async (img: import("sharp").Sharp) => {
    const { data, info } = await img
      // PNG transparente: fundo branco, senão o JPEG fica preto e o texto escuro não se lê.
      .flatten({ background: "#ffffff" })
      .resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true })
      .jpeg({ quality, mozjpeg: !opts.fast })
      .toBuffer({ resolveWithObject: true });
    return { data, mimeType: "image/jpeg" as const, width: info.width, height: info.height };
  };
  const fromHeic = async () => {
    // O libheif já aplica a rotação guardada no ficheiro (irot/imir).
    const raw = await decodeHeic(buf);
    return finish(sharp(Buffer.from(raw.data.buffer, raw.data.byteOffset, raw.data.byteLength), {
      raw: { width: raw.width, height: raw.height, channels: 4 },
    }));
  };
  const heic = isHeic(opts.type, opts.filename, buf);
  try {
    if (heic) return await fromHeic();
    return await finish(sharp(buf, { failOn: "none" }).rotate());
  } catch {
    if (!heic) return null;
    // Tipo enganador (ex. um JPEG com nome .heic): tentar pelo sharp antes de desistir.
    try {
      return await finish(sharp(buf, { failOn: "none" }).rotate());
    } catch {
      return null;
    }
  }
}
