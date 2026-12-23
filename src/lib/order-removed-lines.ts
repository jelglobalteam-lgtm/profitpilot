/**
 * Artigo que saiu da encomenda depois da compra (quantity > currentQuantity) sem
 * entrar outro no lugar. `unitPrice` é o preço já com desconto.
 */
export type RemovedOrderLine = {
  productId?: string;
  title: string;
  quantity: number;
  unitPrice: number;
};

export function removedOrderLines(
  nodes: Array<{
    quantity: number;
    currentQuantity: number | null;
    title: string;
    product?: { id: string } | null;
    originalUnitPriceSet?: { shopMoney: { amount: string } } | null;
    discountedUnitPriceAfterAllDiscountsSet?: { shopMoney: { amount: string } } | null;
  }>,
): RemovedOrderLine[] {
  const out: RemovedOrderLine[] = [];
  // A Shopify põe no fim o que se acrescenta. Se depois do artigo retirado ainda há
  // outro na encomenda, foi uma troca (tamanho, cor, produto) e não uma saída.
  const lastKept = nodes.findLastIndex((n) => (Number(n.currentQuantity) || 0) > 0);
  for (const [i, n] of nodes.entries()) {
    if (i < lastKept) continue;
    if (n.currentQuantity == null) continue;
    const gone = (Number(n.quantity) || 0) - (Number(n.currentQuantity) || 0);
    if (gone <= 0) continue;
    out.push({
      productId: n.product?.id,
      title: n.title,
      quantity: gone,
      unitPrice:
        Number(
          (n.discountedUnitPriceAfterAllDiscountsSet ?? n.originalUnitPriceSet)?.shopMoney.amount,
        ) || 0,
    });
  }
  return out;
}

export function removedLinesEqual(
  next: RemovedOrderLine[],
  prev: Array<{ title?: string | null; quantity?: number | null; unitPrice?: number | null }>,
): boolean {
  return (
    next.length === prev.length &&
    next.every(
      (a, i) =>
        a.title === (prev[i]!.title ?? "") &&
        a.quantity === (prev[i]!.quantity ?? 0) &&
        Math.abs(a.unitPrice - (prev[i]!.unitPrice ?? 0)) < 0.005,
    )
  );
}

/**
 * Venda extra que falhou: o artigo saiu da encomenda sem haver dinheiro devolvido,
 * ou seja, a segunda cobrança nunca entrou (acontece com o AfterSell).
 */
export function failedUpsellLines(order: {
  refunded?: number | null;
  cancelledAt?: Date | string | null;
  removedLines?: Array<{ title?: string | null; quantity?: number | null; unitPrice?: number | null }> | null;
}): { units: number; value: number } {
  if (order.cancelledAt || (order.refunded ?? 0) > 0) return { units: 0, value: 0 };
  let units = 0;
  let value = 0;
  for (const l of order.removedLines ?? []) {
    units += l.quantity ?? 0;
    value += (l.quantity ?? 0) * (l.unitPrice ?? 0);
  }
  return { units, value };
}
