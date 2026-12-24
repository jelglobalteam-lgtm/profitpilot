export type DaySessionRow = {
  dateKey: string;
  sessions: number;
  cart: number;
  checkout: number;
  completed: number;
};

/**
 * Dias a gravar depois de pedir sessões à Shopify. Um dia que a Shopify não
 * devolve, ou devolve todo a zero, fica a 0 só se ainda não tinha valor: se já
 * tinha (por exemplo ontem, que se volta a pedir), mantém-se, para não apagar
 * um valor certo. As sessões de um dia passado nunca descem a zero.
 */
export function sessionRowsToWrite(
  missing: readonly string[],
  rows: readonly DaySessionRow[],
  daysWithValue: ReadonlySet<string>,
): DaySessionRow[] {
  const byKey = new Map(rows.map((r) => [r.dateKey, r]));
  const out: DaySessionRow[] = [];
  for (const dateKey of missing) {
    const hit = byKey.get(dateKey);
    const hitIsZero = hit && !hit.sessions && !hit.cart && !hit.checkout && !hit.completed;
    if (hit && !(hitIsZero && daysWithValue.has(dateKey))) out.push(hit);
    else if (!hit && !daysWithValue.has(dateKey)) {
      out.push({ dateKey, sessions: 0, cart: 0, checkout: 0, completed: 0 });
    }
  }
  return out;
}
