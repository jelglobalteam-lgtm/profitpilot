import { dateKeyInTimezone } from "@/lib/store-timezone";

/** Gasto de hoje no Google Ads, lido na hora. Sem base de dados nem rede, para se poder testar. */

export type SpendAccount = {
  store: string;
  /** Fuso guardado (da conta ou, sem ele, da loja), para quando o Google não o disser. */
  savedTimezone: string;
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

/** O texto do erro pode trazer o número da conta ou um email: tiram-se antes de responder. */
export function cleanError(e: unknown): string {
  const msg = e instanceof Error ? e.message : "";
  return (
    msg
      .replace(/[^\s@]+@[^\s@]+/g, "[email]")
      .replace(/\d[\d-]{6,}\d/g, "[conta]")
      .replace(/[A-Za-z0-9_\-./]{40,}/g, "[…]")
      .slice(0, 300) || "Falha ao ler o Google Ads."
  );
}

async function readAccount(a: SpendAccount, read: SpendReader, clock: () => Date) {
  // Sem o fuso segue-se com o guardado, como na leitura da 1:00.
  const fromGoogle = await read.timezone(a).catch(() => null);
  const fuso = fromGoogle ?? a.savedTimezone;
  const now = clock();
  const dia = dateKeyInTimezone(now, fuso);
  const { spend, currency } = await read.spend(a, dia);
  // Uma resposta vazia também dá 0. Só se aceita se o Google tiver respondido à outra pergunta.
  if (!spend && !fromGoogle) throw new Error("O Google não devolveu dados: não se sabe se o gasto é zero.");
  // Sem gasto o Google não manda a linha, e a moeda que vem é só a de omissão.
  return { gasto_hoje: Math.round(spend * 100) / 100, moeda: spend ? currency : null, dia, fuso, lido_as: now.toISOString() };
}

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
      let erro = "";
      // Cada loja tem a sua autorização: se a primeira falhar, tenta-se a seguinte.
      for (const a of group) {
        try {
          return { lojas, ...(await readAccount(a, read, clock)) };
        } catch (e) {
          erro ||= cleanError(e);
        }
      }
      // Sem leitura fica vazio, nunca 0: um 0 passava por «hoje não se gastou nada».
      return { lojas, gasto_hoje: null, moeda: null, dia: null, fuso: null, lido_as: clock().toISOString(), erro };
    }),
  );
}
