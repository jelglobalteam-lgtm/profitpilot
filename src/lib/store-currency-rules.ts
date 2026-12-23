/** Moeda a gravar quando a da Shopify é diferente da guardada; `null` se não há nada a mudar. */
export function currencyToApply(
  stored: string | null | undefined,
  shop: string | null | undefined,
): string | null {
  const next = (shop ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(next)) return null;
  return next === (stored ?? "").trim().toUpperCase() ? null : next;
}

/** O saldo do Shopify Payments vem na moeda dos pagamentos, que pode não ser a da loja. */
export function paymentsBalanceCurrency(
  store: { currency?: string | null; paymentsPayoutCurrency?: string | null },
  baseCurrency: string,
): string {
  return (store.paymentsPayoutCurrency || store.currency || baseCurrency).toUpperCase();
}
