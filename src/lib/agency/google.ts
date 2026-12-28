import "server-only";
import type { Types } from "mongoose";
import { credentialTokenForPlatform, decryptAdCredentials, googleLoginCustomerIdFromCreds, loadSyncAdAccountsForStore, type AdAccountCredentials } from "@/lib/ad-accounts";
import { accountChanges, type AccountChange, type ChangeEventRow } from "@/lib/agency/compare-core";
import { fromMicros, type MutateOperation, type MutateResponse } from "@/lib/agency/google-core";
import type { AgencyDay } from "@/lib/agency/rules-core";
import {
  GOOGLE_ADS_BASE,
  describeGoogleApiError,
  googleAdsAuthHeaders,
  googleAdsSearch,
  humanizeGoogleAdsError,
  normalizeCustomerId,
  normalizeGoogleAdsTimezone,
  refreshGoogleAccessToken,
  resolveGoogleLoginCustomerId,
} from "@/lib/google-ads";
import { AdAccount } from "@/models/AdAccount";

/**
 * O único sítio da app que altera campanhas no Google. Está desligado enquanto a variável AGENCY_GOOGLE_WRITES não
 * for "on" no servidor. As leituras são só das lojas ligadas na Agência.
 */
export const googleWritesOn = () => process.env.AGENCY_GOOGLE_WRITES?.trim() === "on";

/** Não se sabe se o Google chegou a fazer o pedido: nunca se repete sozinho. */
export class UnconfirmedError extends Error {}

export type AgencyAccount = { customerId: string; refreshToken: string; loginCustomerId?: string };

export async function agencyAccount(storeId: Types.ObjectId): Promise<AgencyAccount> {
  const acc = (await loadSyncAdAccountsForStore(storeId)).find((a) => a.platform === "google");
  if (!acc) throw new Error("A loja não tem conta Google Ads ligada.");
  const customerId = normalizeCustomerId(acc.externalAccountId);
  // Numa conta dividida entre lojas, um teto ou um «Pause» de uma mexia nas campanhas da outra.
  const others = await AdAccount.find({ platform: "google", storeId: { $ne: storeId }, deletedAt: null }).select("externalAccountId").lean();
  if ((acc.allocation ?? 100) !== 100 || others.some((o) => o.externalAccountId.replace(/\D/g, "") === customerId))
    throw new Error("Esta conta Google Ads é partilhada com outra loja: a Agência não a pode gerir.");
  const creds = decryptAdCredentials<AdAccountCredentials>(acc.credentials);
  return { customerId, refreshToken: credentialTokenForPlatform("google", creds), loginCustomerId: googleLoginCustomerIdFromCreds(creds) };
}

async function search<T>(a: AgencyAccount, query: string): Promise<T[]> {
  return googleAdsSearch<T>(await refreshGoogleAccessToken(a.refreshToken), a.customerId, query, a.loginCustomerId, true);
}

export async function readAccount(a: AgencyAccount): Promise<{ suspended: boolean; active: boolean; timeZone: string; currency: string }> {
  const [row] = await search<{ customer?: { status?: string; timeZone?: string; currencyCode?: string } }>(a, "SELECT customer.status, customer.time_zone, customer.currency_code FROM customer LIMIT 1");
  const timeZone = normalizeGoogleAdsTimezone(row?.customer?.timeZone);
  if (!row?.customer?.status || !timeZone || !row.customer.currencyCode) throw new Error("O Google não disse o estado, o fuso ou a moeda da conta.");
  return { suspended: row.customer.status === "SUSPENDED", active: row.customer.status === "ENABLED", timeZone, currency: row.customer.currencyCode };
}

export type LiveCampaign = { id: string; name: string; status: "ENABLED" | "PAUSED"; budget: number | null; budgetResource: string; sharedBudget: boolean };

export async function readCampaigns(a: AgencyAccount): Promise<LiveCampaign[]> {
  type Row = {
    campaign?: { id?: string; name?: string; status?: string };
    campaignBudget?: { resourceName?: string; amountMicros?: string; explicitlyShared?: boolean; referenceCount?: string; period?: string };
  };
  const rows = await search<Row>(
    a,
    "SELECT campaign.id, campaign.name, campaign.status, campaign_budget.resource_name, campaign_budget.amount_micros, campaign_budget.explicitly_shared, campaign_budget.reference_count, campaign_budget.period FROM campaign WHERE campaign.status != 'REMOVED'",
  );
  return rows.flatMap(({ campaign: c, campaignBudget: b }) => {
    if (!c?.id || (c.status !== "ENABLED" && c.status !== "PAUSED")) return [];
    const daily = b?.period === "DAILY";
    return [{ id: String(c.id), name: c.name ?? "", status: c.status, budget: daily ? fromMicros(b?.amountMicros) : null, budgetResource: b?.resourceName ?? "", sharedBudget: Boolean(b?.explicitlyShared) || Number(b?.referenceCount ?? 1) > 1 }];
  });
}

export async function readCampaignDays(a: AgencyAccount, from: string, to: string): Promise<Map<string, AgencyDay[]>> {
  type Row = { campaign?: { id?: string }; segments?: { date?: string }; metrics?: { costMicros?: string; conversions?: number; conversionsValue?: number } };
  const rows = await search<Row>(
    a,
    `SELECT campaign.id, segments.date, metrics.cost_micros, metrics.conversions, metrics.conversions_value FROM campaign WHERE campaign.status != 'REMOVED' AND segments.date BETWEEN '${from}' AND '${to}'`,
  );
  const by = new Map<string, AgencyDay[]>();
  for (const r of rows) {
    if (!r.campaign?.id || !r.segments?.date) continue;
    const id = String(r.campaign.id);
    by.set(id, [...(by.get(id) ?? []), { dateKey: r.segments.date, spend: fromMicros(r.metrics?.costMicros) ?? 0, conversions: Number(r.metrics?.conversions ?? 0), value: Number(r.metrics?.conversionsValue ?? 0) }]);
  }
  return by;
}

/** Orçamentos, pausas e lançamentos feitos na conta, por quem quer que seja. O Google só os guarda 30 dias e exige um limite de linhas. */
export async function readChanges(a: AgencyAccount, from: string, to: string, campaigns: LiveCampaign[]): Promise<AccountChange[]> {
  const rows = await search<ChangeEventRow>(
    a,
    "SELECT change_event.resource_name, change_event.change_date_time, change_event.change_resource_type, change_event.change_resource_name, change_event.resource_change_operation, change_event.user_email, change_event.campaign, change_event.old_resource, change_event.new_resource " +
      `FROM change_event WHERE change_event.change_date_time >= '${from} 00:00:00' AND change_event.change_date_time <= '${to} 23:59:59' AND change_event.change_resource_type IN ('CAMPAIGN', 'CAMPAIGN_BUDGET') ORDER BY change_event.change_date_time DESC LIMIT 10000`,
  );
  // Um orçamento partilhado não é de uma campanha só: essas alterações ficam de fora.
  return accountChanges(rows, new Map(campaigns.filter((c) => c.budgetResource && !c.sharedBudget).map((c) => [c.budgetResource, c.id])));
}

/** Envia alterações, todas ou nenhuma. Com validateOnly o Google só confere e não altera nada. */
export async function mutate(a: AgencyAccount, operations: MutateOperation[], validateOnly = false): Promise<MutateResponse> {
  if (!googleWritesOn()) throw new Error("As alterações no Google estão desligadas na app.");
  const token = await refreshGoogleAccessToken(a.refreshToken);
  const login = await resolveGoogleLoginCustomerId(a.refreshToken, a.customerId, a.loginCustomerId);
  let res: Response;
  let text: string;
  try {
    res = await fetch(`${GOOGLE_ADS_BASE}/customers/${a.customerId}/googleAds:mutate`, {
      method: "POST",
      headers: googleAdsAuthHeaders(token, login),
      body: JSON.stringify({ mutateOperations: operations, partialFailure: false, validateOnly }),
      cache: "no-store",
      signal: AbortSignal.timeout(60_000),
    });
    text = await res.text();
  } catch {
    throw new UnconfirmedError("O Google não respondeu. Confirme na conta se a alteração ficou feita.");
  }
  let json: (MutateResponse & { error?: Parameters<typeof describeGoogleApiError>[1] }) | null = null;
  try {
    json = JSON.parse(text);
  } catch {
    /* tratado abaixo */
  }
  if (res.status >= 500 || (res.ok && !json)) throw new UnconfirmedError("O Google respondeu com um erro. Confirme na conta se a alteração ficou feita.");
  if (!res.ok || !json) throw new Error(humanizeGoogleAdsError(describeGoogleApiError(res.status, json?.error, text), a.customerId));
  return json;
}
