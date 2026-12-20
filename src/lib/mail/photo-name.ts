/**
 * Nome do ficheiro JPG de uma fotografia do cliente: tira a extensão de imagem que já
 * tenha (jpg, jpeg, heic, png…) e põe ".jpg" uma só vez, para não sair "foto.jpg.jpg".
 */
export function jpegFileName(name: string | null | undefined, fallback = "fotografia"): string {
  const base = (name ?? "").trim().replace(/(\.(jpe?g|jfif|heic|heif|hif|png|webp|gif|tiff?|bmp|avif))+$/i, "").trim();
  return `${base || fallback}.jpg`;
}
