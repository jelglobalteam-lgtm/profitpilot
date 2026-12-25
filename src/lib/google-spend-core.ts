import { dateKeyInTimezone } from "@/lib/store-timezone";

/** Gasto de hoje no Google Ads, lido na hora. Sem base de dados nem rede, para se poder testar. */

export type SpendAccount = {
  store: string;
  storeTimezone: string;
  /** Só para juntar a mesma conta usada por duas lojas. Nunca sai na resposta. */
  customerId: string;
  refreshToken: string;
  loginCustomerId?: string;
};

export type SpendReader = {
  timezone: (a: SpendAccount) => Promise<string | null>;
  spend: (a: SpendAccount, dateKey: string) => Promise<{ spend: number; currency: string }>;
};

export type SpendToday = {
  lojas: string[];
  gasto_hoje: number | null;
  moeda: string | null;
  dia: string | null;
  fuso: string | null;
  lido_as: string;
  erro?: string;
};

/** Um gasto por conta Google: se duas lojas usam a mesma conta, vem uma só vez, com as duas lojas. */
export async function readSpendToday(accounts: SpendAccount[], read: SpendReader, clock: () => Date = () => new Date()): Promise<SpendToday[]> {
  const byAccount = new Map<string, SpendAccount[]>();
  for (const a of accounts) {
    const key = a.customerId.replace(/\D/g, "");
    byAccount.set(key, [...(byAccount.get(key) ?? []), a]);
  }
  return Promise.all(
    [...byAccount.values()].map(async (group) => {
      const lojas = [...new Set(group.map((a) => a.store))];
      const a = group[0];
      try {
        // O dia do Google é o do fuso da conta, que pode não ser o da loja.
        const fuso = (await read.timezone(a)) ?? a.storeTimezone;
        const now = clock();
        const dia = dateKeyInTimezone(now, fuso);
        const { spend, currency } = await read.spend(a, dia);
        return { lojas, gasto_hoje: Math.round(spend * 100) / 100, moeda: currency, dia, fuso, lido_as: now.toISOString() };
      } catch (e) {
        // Sem leitura fica vazio, nunca 0: um 0 passava por «hoje não se gastou nada».
        return { lojas, gasto_hoje: null, moeda: null, dia: null, fuso: null, lido_as: clock().toISOString(), erro: e instanceof Error ? e.message : "Falha ao ler o Google Ads." };
      }
    }),
  );
}
