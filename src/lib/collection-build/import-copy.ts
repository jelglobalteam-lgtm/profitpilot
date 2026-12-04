/**
 * Textos dos produtos importados, escritos pelo Claude no chat (sem API paga):
 * a app prepara o texto de origem e as lojas; o Claude lê com
 * collection_import_pending e guarda com collection_import_save.
 */

export type CopyOption = { name: string; values: string[] };

export type ProductCopy = {
  title: string;
  handle: string;
  productType: string;
  descriptionHtml: string;
  seoTitle: string;
  seoDescription: string;
  options: CopyOption[];
};

/** Texto de partida: o produto do concorrente (novo) ou o da loja base (já existia). */
export type CopySource = {
  kind?: "source" | "base";
  title: string;
  descriptionHtml: string;
  productType: string;
  options: CopyOption[];
};

/** Loja para a qual se escreve. */
export type CopyStore = {
  /** ID da loja (chave nos textos guardados). */
  key: string;
  name: string;
  locale: string;
  currency: string;
  /** Frase de fecho da descrição e do SEO. */
  closing: string;
  /** Títulos e tipos de produto que a loja já usa (para seguir o estilo). */
  titles: string[];
  types: string[];
  /** Nomes de opção fixos desta loja (ex.: Colore/Taglia). */
  optionNames?: { color: string; size: string };
  ukSizes?: boolean;
};

export const COPY_RULES = [
  "Escreva um texto por loja, na língua da loja (locale).",
  "title: no estilo dos títulos de exemplo da loja (normalmente «Nome | Descrição curta»); o nome próprio é adaptado ao mercado (ex.: Chiara em italiano, Clara em neerlandês ou inglês).",
  "handle: palavras em minúsculas sem acentos, separadas por hífen, a partir do título na língua da loja.",
  "productType: categoria curta na língua da loja; reutilize um dos tipos que a loja já usa quando servir.",
  "descriptionHtml: reescreva a descrição de origem na língua da loja (não palavra a palavra), só com <p>, <ul>, <li>, <strong> e <br>. Mantenha os factos (material, corte, detalhes, cuidados). Retire o nome da loja de origem, links, envios, devoluções, tabelas de tamanhos e stock. Termine com a frase de fecho da loja num <p> próprio.",
  "seoTitle: até 70 caracteres. seoDescription: até 160 caracteres, a acabar com a frase de fecho quando couber.",
  "options: as mesmas opções pela mesma ordem, cada uma com o mesmo número de valores pela mesma ordem da origem. Use os nomes fixos da loja (optionNames) nas opções de cor e tamanho. Traduza os nomes das cores. Tamanhos ficam iguais, exceto nas lojas com ukSizes: XS = «UK 6 (XS)», S = «UK 8 (S)», M = «UK 10 (M)», L = «UK 12 (L)», XL = «UK 14 (XL)», 2XL/XXL = «UK 16 (2XL)», 3XL/XXXL = «UK 18 (3XL)». Nunca «Color» em inglês: «Colour».",
  "Nunca mencione a loja de origem nem a marca dela, e não invente características.",
].join("\n");

/** Valida um texto guardado pelo Claude contra as opções de origem. Devolve o erro ou null. */
export function copyError(copy: unknown, source: CopySource): string | null {
  const c = copy as Partial<ProductCopy> | null;
  if (!c || typeof c !== "object") return "texto em falta";
  for (const f of ["title", "descriptionHtml", "productType"] as const) {
    if (typeof c[f] !== "string" || !c[f]!.trim()) return `falta ${f}`;
  }
  if (!Array.isArray(c.options) || c.options.length !== source.options.length) {
    return `options tem de ter ${source.options.length} opções, pela ordem da origem`;
  }
  for (let i = 0; i < source.options.length; i++) {
    const o = c.options[i];
    if (!o || typeof o.name !== "string" || !Array.isArray(o.values) || o.values.length !== source.options[i].values.length) {
      return `a opção ${i + 1} tem de ter ${source.options[i].values.length} valores, pela ordem da origem`;
    }
  }
  return null;
}

export function normalizeCopy(c: ProductCopy): ProductCopy {
  return {
    title: String(c.title).trim(),
    handle: String(c.handle ?? ""),
    productType: String(c.productType).trim(),
    descriptionHtml: String(c.descriptionHtml),
    seoTitle: String(c.seoTitle ?? c.title),
    seoDescription: String(c.seoDescription ?? ""),
    options: c.options.map((o) => ({ name: String(o.name), values: o.values.map(String) })),
  };
}
