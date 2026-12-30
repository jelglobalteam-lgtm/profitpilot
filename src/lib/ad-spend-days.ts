/** Gasto por conta e por dia, lido de uma só vez, para somar por período sem voltar à base de dados. */
export type SpendDay = { account: string; day: string; spend: number };

/** Soma do período (dias incluídos, AAAA-MM-DD), só destas contas se forem dadas. null quando não há registos: não é o mesmo que gasto zero. */
export function spendBetween(rows: SpendDay[], from: string, to: string, accounts?: string[]): number | null {
  let found = false;
  let sum = 0;
  for (const r of rows) {
    if (r.day < from || r.day > to || (accounts && !accounts.includes(r.account))) continue;
    found = true;
    sum += r.spend;
  }
  return found ? Math.round(sum * 100) / 100 : null;
}
