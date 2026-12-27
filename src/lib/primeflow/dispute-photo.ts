import { MAX_DISPUTE_PHOTOS } from "@/lib/photo-check-core";

/** A PrimeFlow aceita uma só imagem por disputa: várias fotografias juntam-se numa grelha, sem cortar nenhuma. */

export { MAX_DISPUTE_PHOTOS };
const CELL = 1000;
const GAP = 16;

/** Zona a manter, em percentagem: [esquerda, topo, direita, fundo]. Serve para tirar caras, moradas e etiquetas. */
export function parseCrop(v: unknown): [number, number, number, number] | null {
  const n = Array.isArray(v) ? v.map(Number) : [];
  const [left, top, right, bottom] = n;
  if (n.length !== 4 || n.some((x) => !(x >= 0 && x <= 100)) || right - left < 5 || bottom - top < 5) return null;
  return [left, top, right, bottom];
}

export async function cropPhoto(photo: Buffer, [left, top, right, bottom]: [number, number, number, number]): Promise<Buffer> {
  const sharp = (await import("sharp")).default;
  const { width, height } = await sharp(photo).metadata();
  const x = Math.floor((width * left) / 100);
  const y = Math.floor((height * top) / 100);
  return sharp(photo)
    .extract({ left: x, top: y, width: Math.max(1, Math.floor((width * right) / 100) - x), height: Math.max(1, Math.floor((height * bottom) / 100) - y) })
    .jpeg({ quality: 88, mozjpeg: true })
    .toBuffer();
}

export async function joinPhotos(photos: Buffer[]): Promise<Buffer> {
  if (!photos.length || photos.length > MAX_DISPUTE_PHOTOS) throw new Error(`entre 1 e ${MAX_DISPUTE_PHOTOS} fotografias`);
  if (photos.length === 1) return photos[0];
  const sharp = (await import("sharp")).default;
  const cols = photos.length <= 4 ? 2 : 3;
  const rows = Math.ceil(photos.length / cols);
  const cells = await Promise.all(photos.map((p) => sharp(p).resize({ width: CELL, height: CELL, fit: "contain", background: "#ffffff" }).toBuffer()));
  return sharp({
    create: { width: cols * CELL + (cols - 1) * GAP, height: rows * CELL + (rows - 1) * GAP, channels: 3, background: "#ffffff" },
  })
    .composite(cells.map((input, i) => ({ input, left: (i % cols) * (CELL + GAP), top: Math.floor(i / cols) * (CELL + GAP) })))
    .jpeg({ quality: 82, mozjpeg: true })
    .toBuffer();
}
