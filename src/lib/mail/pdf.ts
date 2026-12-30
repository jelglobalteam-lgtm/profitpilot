/**
 * Ler um PDF que veio num email: o texto ou, quando foi digitalizado (as páginas são fotografias), as imagens.
 */

const MAX_PDF_PAGES = 30;
const MAX_PDF_IMAGES = 6;
/** Abaixo disto por página, o PDF é uma digitalização: o que interessa está na imagem. */
const FEW_LETTERS = 100;
/** Mais pequeno do que isto é logótipo ou ícone. */
const MIN_IMAGE_SIDE = 300;
const MAX_IMAGE_PIXELS = 40_000_000;
/** Uma imagem estragada pode nunca chegar: segue-se com as outras. */
const IMAGE_WAIT_MS = 10_000;

type PageImage = { page: number; data: Buffer; mimeType: "image/jpeg" };
/** missing: páginas de que ficou alguma coisa por mostrar: sem texto nem imagem, com imagens que não se abrem, ou para lá do limite. */
type PdfContent = { pages: number; text: string; images: PageImage[]; missing: number[] };
type RawImage = { width: number; height: number; data?: Uint8Array | Uint8ClampedArray };

export const isPdf = (type: string, filename: string | undefined, buf: Uint8Array) =>
  type === "application/pdf" || /\.pdf$/i.test(filename?.trim() ?? "") || Buffer.from(buf.subarray(0, 5)).toString("latin1") === "%PDF-";

/** Os pontos da imagem como o sharp os quer. Preto e branco vem com oito pontos em cada byte. */
function pixels({ width, height, data }: RawImage): { data: Buffer; channels: 1 | 3 | 4 } | null {
  if (!data) return null;
  const channels = data.length / (width * height);
  if (channels === 1 || channels === 3 || channels === 4) {
    return { data: Buffer.from(data.buffer, data.byteOffset, data.byteLength), channels };
  }
  const row = Math.ceil(width / 8);
  if (data.length !== row * height) return null;
  const out = Buffer.alloc(width * height);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) out[y * width + x] = (data[y * row + (x >> 3)] >> (7 - (x & 7))) & 1 ? 255 : 0;
  }
  return { data: out, channels: 1 };
}

export async function readPdf(bytes: Uint8Array, maxPx: number): Promise<PdfContent> {
  const { getDocumentProxy, extractText, getResolvedPDFJS } = await import("unpdf");
  // O leitor fica com a memória que recebe: vai uma cópia.
  const pdf = await getDocumentProxy(new Uint8Array(bytes), { maxImageSize: MAX_IMAGE_PIXELS });
  try {
    const { text: byPage } = await extractText(pdf, { mergePages: false });
    const text = byPage
      .slice(0, MAX_PDF_PAGES)
      .map((t, i) => (t.trim() && byPage.length > 1 ? `(página ${i + 1}) ${t.trim()}` : t.trim()))
      .filter(Boolean)
      .join("\n\n");
    const images: PageImage[] = [];
    const lost = new Set<number>();
    const { OPS } = await getResolvedPDFJS();
    const sharp = (await import("sharp")).default;
    for (let n = 1; n <= Math.min(pdf.numPages, MAX_PDF_PAGES) && images.length < MAX_PDF_IMAGES; n++) {
      if (byPage[n - 1].trim().length >= FEW_LETTERS) continue;
      const page = await pdf.getPage(n);
      const ops = await page.getOperatorList();
      for (let i = 0; i < ops.fnArray.length; i++) {
        if (ops.fnArray[i] !== OPS.paintImageXObject) continue;
        if (images.length >= MAX_PDF_IMAGES) {
          lost.add(n);
          break;
        }
        const name = String(ops.argsArray[i][0]);
        const store = name.startsWith("g_") ? page.commonObjs : page.objs;
        let timer: NodeJS.Timeout | undefined;
        const raw = await Promise.race([
          new Promise<RawImage | null>((resolve) => store.get(name, resolve)),
          new Promise<null>((resolve) => (timer = setTimeout(resolve, IMAGE_WAIT_MS, null))),
        ]).finally(() => clearTimeout(timer));
        if (raw && Math.min(raw.width, raw.height) < MIN_IMAGE_SIDE) continue;
        const px = raw && pixels(raw);
        if (!px) {
          lost.add(n);
          continue;
        }
        const data = await sharp(px.data, { raw: { width: raw.width, height: raw.height, channels: px.channels } })
          .rotate(page.rotate)
          .flatten({ background: "#ffffff" })
          .resize({ width: maxPx, height: maxPx, fit: "inside", withoutEnlargement: true })
          .jpeg({ quality: 78 })
          .toBuffer();
        images.push({ page: n, data, mimeType: "image/jpeg" });
      }
      page.cleanup();
    }
    const seen = new Set(images.map((i) => i.page));
    const missing = byPage.flatMap((t, i) => ((seen.has(i + 1) && !lost.has(i + 1)) || (i < MAX_PDF_PAGES && t.trim().length >= FEW_LETTERS) ? [] : [i + 1]));
    return { pages: pdf.numPages, text, images, missing };
  } finally {
    await pdf.loadingTask.destroy();
  }
}
