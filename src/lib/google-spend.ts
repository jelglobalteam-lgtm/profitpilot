import "server-only";
import type { Types } from "mongoose";
import {
  decryptAdCredentials,
  googleLoginCustomerIdFromCreds,
  loadSyncAdAccountsForStore,
  type AdAccountCredentials,
} from "@/lib/ad-accounts";
import { fetchGoogleAdSpendForDay, fetchGoogleCustomerTimezone } from "@/lib/google-ads";
import { readSpendToday, type SpendAccount } from "@/lib/google-spend-core";
import { normalizeStoreTimezone } from "@/lib/store-timezone";

/**
 * Pergunta ao Google o gasto de hoje. Só lê: não grava em adcampaigndays nem marca a conta como lida,
 * por isso os números da app continuam a ser os da leitura da 1:00.
 */
export const GOOGLE_SPEND_TOOL = {
  name: "google_ads_spend_today",
  description:
    "Google Ads: gasto de hoje até agora, por conta, lido na hora no Google (a app só o lê à 1:00). " +
    "Traz a moeda da conta, o dia e o fuso da conta e a hora da leitura (UTC). O Google pode demorar algumas horas a contar os cliques mais recentes. " +
    "Se a leitura falhar, 'gasto_hoje' vem vazio, com o erro: não é zero. Com gasto 0 a moeda vem vazia. Só leitura: não grava nada nem muda os números da app.",
  inputSchema: { type: "object", properties: {}, additionalProperties: false },
};

export async function googleSpendToday(stores: { _id: Types.ObjectId; name: string; ianaTimezone?: string | null }[]) {
  const failed: string[] = [];
  const accounts: SpendAccount[] = [];
  for (const s of stores) {
    const acc = (await loadSyncAdAccountsForStore(s._id)).find((a) => a.platform === "google");
    if (!acc) continue;
    try {
      const creds = decryptAdCredentials<AdAccountCredentials>(acc.credentials);
      accounts.push({
        store: s.name,
        savedTimezone: normalizeStoreTimezone(acc.ianaTimezone ?? s.ianaTimezone),
        customerId: acc.externalAccountId,
        refreshToken: "refreshToken" in creds ? creds.refreshToken : "",
        loginCustomerId: googleLoginCustomerIdFromCreds(creds),
      });
    } catch {
      failed.push(s.name);
    }
  }
  const contas = await readSpendToday(accounts, {
    timezone: (a) => fetchGoogleCustomerTimezone(a.refreshToken, a.customerId, a.loginCustomerId),
    spend: (a, dateKey) => fetchGoogleAdSpendForDay(a.refreshToken, a.customerId, dateKey, a.loginCustomerId, true),
  });
  return { contas, ...(failed.length ? { sem_leitura: failed.map((loja) => `${loja}: a ligação ao Google tem de ser feita outra vez.`) } : {}) };
}
