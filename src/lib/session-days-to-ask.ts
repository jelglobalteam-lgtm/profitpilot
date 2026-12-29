/** Versão a partir da qual o filtro do pedido é o atual: o que se guardou antes media outra coisa e apaga-se. */
export const SESSION_FILTER_VERSION = 2;

/**
 * Subir para voltar a pedir à Shopify todos os dias guardados.
 * 3: até 24/12/2026 cada dia fechava à meia-noite com o valor da madrugada, com poucas visitas, e nunca mais
 * se corrigia. Os dias novos já ficavam certos; os antigos só se corrigem se voltarem a ser pedidos.
 */
export const SESSION_METRICS_QUERY_VERSION = 3;

type Counts = { sessions: number; cart: number; checkout: number; completed: number };

const isZero = (d: Counts) => !d.sessions && !d.cart && !d.checkout && !d.completed;

/**
 * Dias a pedir à Shopify. Com `askAll`, todos, por cima do que está guardado e sem apagar nada antes:
 * se a Shopify falhar a meio, os valores antigos ficam até à próxima tentativa.
 */
export function sessionDaysToAsk(
  keys: readonly string[],
  stored: ReadonlyMap<string, Counts>,
  opts: { askAll: boolean; hadError: boolean; isClosed: (dateKey: string) => boolean },
): string[] {
  if (opts.askAll) return [...keys];
  return keys.filter((k) => {
    const existing = stored.get(k);
    return !existing || !opts.isClosed(k) || (opts.hadError && isZero(existing));
  });
}
