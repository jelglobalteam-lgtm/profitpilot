import "server-only";
import type { Types } from "mongoose";
import {
  credentialTokenForPlatform,
  decryptAdCredentials,
  googleLoginCustomerIdFromCreds,
  loadSyncAdAccountsForStore,
  type AdAccountCredentials,
} from "@/lib/ad-accounts";
import { invalidateAdCampaignsCache } from "@/lib/ad-campaigns-cache";
import { conversionRefreshRange, planConversionUpdates } from "@/lib/ad-conversion-refresh-core";
import { fetchGoogleCampaignConversions } from "@/lib/google-ads";
import { invalidateWorkspaceMetricsCache } from "@/lib/metrics-summary-cache";
import { dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";
import { AdCampaignDay } from "@/models/AdCampaignDay";

/**
 * Relê no Google as vendas por campanha dos últimos dias e corrige as que mudaram.
 * Só mexe em `conversions` e `conversionValue` de linhas que já existem: o gasto, o estado da campanha
 * e `syncedAt` (que diz se o dia ficou fechado) não mudam. Uma falha não apaga o que está gravado.
 */
export async function refreshGoogleConversionsForStore(store: {
  _id: Types.ObjectId;
  workspaceId: Types.ObjectId;
  ianaTimezone?: string | null;
}): Promise<{ updated: number; failed: boolean }> {
  const storeId = String(store._id);
  try {
    const acc = (await loadSyncAdAccountsForStore(store._id)).find((a) => a.platform === "google");
    const range = conversionRefreshRange(dateKeyInTimezone(new Date(), normalizeStoreTimezone(store.ianaTimezone)));
    if (!acc || !range) return { updated: 0, failed: false };

    const creds = decryptAdCredentials<AdAccountCredentials>(acc.credentials);
    const google = await fetchGoogleCampaignConversions(
      credentialTokenForPlatform("google", creds),
      acc.externalAccountId,
      range.from,
      range.to,
      googleLoginCustomerIdFromCreds(creds),
    );
    const saved = await AdCampaignDay.find({
      storeId: store._id,
      adAccountId: acc._id,
      platform: "google",
      dateKey: { $gte: range.from, $lte: range.to },
    })
      .select("dateKey campaignId conversions conversionValue")
      .lean();

    const { updates, withoutRow } = planConversionUpdates(saved, google, acc.allocation ?? 100);
    if (withoutRow) console.warn("[vendas por campanha]", storeId, `${withoutRow} dias de campanha com vendas e sem linha gravada.`);
    if (!updates.length) return { updated: 0, failed: false };

    await AdCampaignDay.bulkWrite(
      updates.map((u) => ({
        updateOne: {
          filter: { _id: u.row._id },
          update: { $set: { conversions: u.conversions, conversionValue: u.conversionValue } },
        },
      })),
    );
    invalidateWorkspaceMetricsCache(String(store.workspaceId));
    invalidateAdCampaignsCache(storeId);
    return { updated: updates.length, failed: false };
  } catch (e) {
    console.error("[vendas por campanha]", storeId, e instanceof Error ? e.message : e);
    return { updated: 0, failed: true };
  }
}
