import "server-only";
import { connectToDatabase } from "@/lib/db";
import { AdAccount } from "@/models/AdAccount";
import { Store } from "@/models/Store";
import { loadSyncAdAccountsForStore } from "@/lib/ad-accounts";
import { syncAdSpendIfDue } from "@/lib/ad-intraday-sync";
import { syncMissingAdMetricsForStore } from "@/lib/ad-metrics-backfill";

let running = false;

export type AdBackgroundSyncResult = {
  stores: number;
  /** Lojas cuja leitura falhou: as outras continuam. */
  failed: number;
  intradaySynced: number;
  intradayThrottled: number;
  backfillDays: number;
  skippedOverlap: boolean;
};

/**
 * Sync contínuo de ads enquanto o processo Node está activo (instrumentation local).
 * Hoje: throttle por conta (= `AD_SYNC_INTERVAL_MINUTES`, predefinição 30).
 * Lacunas/parciais: até 14 dias por loja por ciclo.
 */
export async function runDueAdSyncs(): Promise<AdBackgroundSyncResult> {
  if (running) {
    return {
      stores: 0,
      failed: 0,
      intradaySynced: 0,
      intradayThrottled: 0,
      backfillDays: 0,
      skippedOverlap: true,
    };
  }
  running = true;

  const result: AdBackgroundSyncResult = {
    stores: 0,
    failed: 0,
    intradaySynced: 0,
    intradayThrottled: 0,
    backfillDays: 0,
    skippedOverlap: false,
  };

  try {
    await connectToDatabase();
    const stores = await Store.find({
      deletedAt: null,
      status: "active",
    })
      .select("_id workspaceId")
      .lean();

    for (const store of stores) {
      const accounts = await loadSyncAdAccountsForStore(store._id);
      if (!accounts.length) continue;

      result.stores++;
      const storeId = String(store._id);
      const workspaceId = String(store.workspaceId);

      try {
        const intraday = await syncAdSpendIfDue(storeId, workspaceId);
        if (intraday.synced) result.intradaySynced++;
        else if (intraday.skippedReason === "throttled") result.intradayThrottled++;

        const backfill = await syncMissingAdMetricsForStore(storeId, {
          maxDays: 14,
        });
        result.backfillDays += backfill.synced;
        // Uma conta que não respondeu não lança erro: fica escrito na conta.
        if (backfill.conversionsFailed || (await AdAccount.exists({ storeId: store._id, deletedAt: null, status: { $ne: "disconnected" }, lastSyncError: { $nin: [null, ""] } }))) result.failed++;
      } catch (e) {
        console.error("[anúncios]", storeId, e instanceof Error ? e.message : e);
        result.failed++;
      }
    }
  } finally {
    running = false;
  }

  return result;
}
