/**
 * Assinatura de imagem para reconhecer o mesmo produto em lojas diferentes,
 * mesmo com outro nome de ficheiro, tamanho ou compressão.
 *
 * 1. Recorta o produto do fundo liso (cor média da moldura).
 * 2. dHash de 256 bits (grelha 17×16 em tons de cinzento) → forma.
 * 3. Cor média numa grelha 4×4 (48 bytes RGB) → distingue preto de branco.
 *
 * Formato: `<64 hex dos bits>:<96 hex das cores>`.
 * Afinado com fotografias reais (sapatilhas Boston da Aurea contra as da
 * RivaSylt, casacos): mesma foto ≈ 0, mesmo produto noutra foto ≤ 0,26,
 * produtos diferentes ≥ 0,31.
 */

export type Box = { left: number; top: number; width: number; height: number };

/** Caixa do produto: píxeis que se afastam da cor média da moldura. */
export function contentBox(rgb: Uint8Array, w: number, h: number, threshold = 60): Box {
  const border: number[] = [];
  for (let x = 0; x < w; x++) border.push(x, (h - 1) * w + x);
  for (let y = 0; y < h; y++) border.push(y * w, y * w + w - 1);
  const avg = [0, 0, 0];
  for (const p of border) for (let c = 0; c < 3; c++) avg[c] += rgb[p * 3 + c];
  for (let c = 0; c < 3; c++) avg[c] /= border.length;

  let x0 = w, y0 = h, x1 = -1, y1 = -1;
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const p = (y * w + x) * 3;
      const d =
        Math.abs(rgb[p] - avg[0]) + Math.abs(rgb[p + 1] - avg[1]) + Math.abs(rgb[p + 2] - avg[2]);
      if (d > threshold) {
        if (x < x0) x0 = x;
        if (y < y0) y0 = y;
        if (x > x1) x1 = x;
        if (y > y1) y1 = y;
      }
    }
  }
  if (x1 < x0 || y1 < y0) return { left: 0, top: 0, width: w, height: h };
  return { left: x0, top: y0, width: x1 - x0 + 1, height: y1 - y0 + 1 };
}

/** dHash: `gray` tem `cols`×`rows` (cols = bits por linha + 1). Devolve hex. */
export function dHashBits(gray: Uint8Array, cols: number, rows: number): string {
  let bits = "";
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols - 1; c++) {
      bits += gray[r * cols + c] < gray[r * cols + c + 1] ? "1" : "0";
    }
  }
  let hex = "";
  for (let i = 0; i < bits.length; i += 4) hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
  return hex;
}

export function encodeSignature(bitsHex: string, colors: Uint8Array): string {
  return `${bitsHex}:${Array.from(colors, (v) => v.toString(16).padStart(2, "0")).join("")}`;
}

const BITS_HEX = 64;
const COLOR_HEX = 96;

function isSignature(s: string | null | undefined): s is string {
  if (!s) return false;
  const [b, c] = s.split(":");
  return b?.length === BITS_HEX && c?.length === COLOR_HEX;
}

/**
 * Distância entre assinaturas: fração de bits diferentes + diferença média
 * de cor (0 = iguais). null se alguma não for uma assinatura válida.
 */
export function signatureDistance(a: string | null | undefined, b: string | null | undefined): number | null {
  if (!isSignature(a) || !isSignature(b)) return null;
  const [ab, ac] = a.split(":");
  const [bb, bc] = b.split(":");
  let bitDiff = 0;
  for (let i = 0; i < BITS_HEX; i++) {
    let x = parseInt(ab[i], 16) ^ parseInt(bb[i], 16);
    while (x) {
      bitDiff += x & 1;
      x >>= 1;
    }
  }
  let colorDiff = 0;
  for (let i = 0; i < COLOR_HEX; i += 2) {
    colorDiff += Math.abs(parseInt(ac.slice(i, i + 2), 16) - parseInt(bc.slice(i, i + 2), 16));
  }
  return bitDiff / (BITS_HEX * 4) + colorDiff / (COLOR_HEX / 2) / 255;
}

export function isCurrentSignature(s: string | null | undefined): boolean {
  return isSignature(s);
}
