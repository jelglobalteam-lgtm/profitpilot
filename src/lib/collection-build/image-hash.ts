/**
 * Impressão digital de imagem (dHash de 64 bits). Duas imagens iguais,
 * mesmo com outro nome de ficheiro ou outra compressão, dão hashes com
 * distância de Hamming pequena.
 */

/** `gray`: 9×8 píxeis em tons de cinzento, por linhas. Devolve 16 hex. */
export function dHashFromGray(gray: Uint8Array): string {
  if (gray.length !== 72) throw new Error("dHash precisa de 9×8 píxeis.");
  let hex = "";
  for (let row = 0; row < 8; row++) {
    let byte = 0;
    for (let col = 0; col < 8; col++) {
      const left = gray[row * 9 + col];
      const right = gray[row * 9 + col + 1];
      byte = (byte << 1) | (left < right ? 1 : 0);
    }
    hex += byte.toString(16).padStart(2, "0");
  }
  return hex;
}

export function hammingHex(a: string, b: string): number {
  if (a.length !== b.length) return 64;
  let d = 0;
  for (let i = 0; i < a.length; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x) {
      d += x & 1;
      x >>= 1;
    }
  }
  return d;
}
