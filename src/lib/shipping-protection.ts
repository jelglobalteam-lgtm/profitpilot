/**
 * A proteção de envio vende-se no carrinho como um artigo da loja, mas é um serviço: não tem custo
 * de fornecedor, não se cota, não vai no pacote e não paga taxa da UE. As linhas das encomendas não
 * guardam o SKU, por isso reconhece-se pelo título que o artigo tem em cada loja.
 */
export const SHIPPING_PROTECTION_TITLES = [
  "Protezione Spedizione",
  "Shipping Protection",
  "Verzendbescherming",
] as const;

const TITLES = new Set<string>(SHIPPING_PROTECTION_TITLES.map((t) => t.toLowerCase()));

export function isShippingProtection(title?: string | null): boolean {
  return TITLES.has((title ?? "").trim().toLowerCase());
}

/** Peça da PrimeFlow que é a proteção: fica lá «Not quoted» e por pagar para sempre. O `item` é «título / variante». */
export const isProtectionPart = (part: { item: string }): boolean => isShippingProtection(part.item.split(" / ")[0]);

/** As peças que se cotam, pagam e enviam. */
export const goodsParts = <T extends { item: string }>(parts: T[]): T[] => parts.filter((p) => !isProtectionPart(p));

/** Um processamento só com a proteção não é um envio: não tem pacote nem rastreio. */
export const isProtectionFulfillment = (titles: string[]): boolean => titles.length > 0 && titles.every(isShippingProtection);

/**
 * Se só falta processar a proteção, a encomenda já foi toda enviada. A Shopify continua a dizer
 * «parcialmente processada», porque ninguém processa uma linha que não vai no pacote.
 */
export function shippedFulfillmentStatus(
  status: string,
  lines: { title?: string | null; unfulfilledQuantity?: number | null }[],
): string {
  if (status.toLowerCase() !== "partially_fulfilled") return status;
  const waiting = lines.filter((l) => (l.unfulfilledQuantity ?? 1) > 0);
  return waiting.length > 0 && waiting.every((l) => isShippingProtection(l.title)) ? status.replace(/^partially_/i, "") : status;
}

/** Encomenda sem nada para enviar: só tem a proteção (ou ficou só com ela). */
export function onlyShippingProtection(lines: { title?: string | null; quantity?: number | null }[]): boolean {
  const kept = lines.filter((l) => (l.quantity ?? 0) > 0);
  return kept.length > 0 && kept.every((l) => isShippingProtection(l.title));
}

/** Separa os artigos da proteção de envio, que conta na faturação mas não como produto. */
export function splitProtection<
  T extends { title?: string | null; quantity?: number | null; unitPrice?: number | null },
>(lines: T[]): { goods: T[]; protectionValue: number } {
  return {
    goods: lines.filter((l) => !isShippingProtection(l.title)),
    protectionValue: lines
      .filter((l) => isShippingProtection(l.title))
      .reduce((s, l) => s + (l.unitPrice ?? 0) * (l.quantity ?? 0), 0),
  };
}
