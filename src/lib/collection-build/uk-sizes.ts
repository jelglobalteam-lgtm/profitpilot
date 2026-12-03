/** Tamanhos de letra → formato UK da Marlow & Co (ex.: "UK 8 (S)"). */
const UK_BY_LETTER: Record<string, { uk: number; label: string }> = {
  XS: { uk: 6, label: "XS" },
  S: { uk: 8, label: "S" },
  M: { uk: 10, label: "M" },
  L: { uk: 12, label: "L" },
  XL: { uk: 14, label: "XL" },
  "2XL": { uk: 16, label: "2XL" },
  XXL: { uk: 16, label: "2XL" },
  "3XL": { uk: 18, label: "3XL" },
  XXXL: { uk: 18, label: "3XL" },
  "4XL": { uk: 20, label: "4XL" },
  "5XL": { uk: 22, label: "5XL" },
};

export function toUkSize(value: string): string {
  const hit = UK_BY_LETTER[value.trim().toUpperCase()];
  return hit ? `UK ${hit.uk} (${hit.label})` : value;
}

/** Nomes de opção que representam tamanho, em várias línguas. */
export function isSizeOptionName(name: string): boolean {
  return /^(taglia|size|maat|grootte|talla|tamanho|größe|grosse|taille)$/i.test(
    name.trim(),
  );
}
