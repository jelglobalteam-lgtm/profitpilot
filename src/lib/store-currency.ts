import "server-only";
import type { AnyBulkWriteOperation } from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { reconcileDailyMetricsForStore } from "@/lib/daily-metrics-snapshot";
import { convertToBaseCurrency } from "@/lib/fx";
import { invalidateWorkspaceMetricsCache } from "@/lib/metrics-summary-cache";
import { applyOrderFeesFromShopify } from "@/lib/order-fees-from-shopify";
import { buildOrderAmountsBase } from "@/lib/order-money";
import { orderNetRevenue } from "@/lib/order-revenue";
import { currencyToApply } from "@/lib/store-currency-rules";
import { dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";
import { Order } from "@/models/Order";
import { ProductCost } from "@/models/ProductCost";
import { Store, type StoreDoc } from "@/models/Store";
import { Workspace } from "@/models/Workspace";

/** Volta a converter para a moeda base as encomendas e os reembolsos já gravados. */
async function reconvertStoreOrders(store: StoreDoc, storeCurrency: string): Promise<number> {
  const workspace = await Workspace.findById(store.workspaceId).select("baseCurrency").lean();
  const baseCurrency = workspace?.baseCurrency ?? "EUR";
  const tz = normalizeStoreTimezone(store.ianaTimezone);

  const orders = await Order.find({ storeId: store._id })
    .select(
      "currency orderDate subtotal totalPrice refunded netRevenue cogs manualCogs shipping fees refundLines",
    )
    .lean();

  // Isto só corre uma vez: com câmbio aproximado, mais vale parar e tentar depois.
  const checked = new Set<string>();
  const requireRealRate = async (currency: string, dateKey: string) => {
    const key = `${currency}|${dateKey}`;
    if (checked.has(key)) return;
    const { usedFallback } = await convertToBaseCurrency(1, currency, baseCurrency, dateKey);
    if (usedFallback) throw new Error(`Sem câmbio ${currency}→${baseCurrency} para ${dateKey}.`);
    checked.add(key);
  };

  const ops: AnyBulkWriteOperation[] = [];
  for (const o of orders) {
    const currency = (o.currency || storeCurrency).toUpperCase();
    const manualCogs = o.manualCogs ?? null;
    await requireRealRate(currency, dateKeyInTimezone(new Date(o.orderDate), tz));
    const amountsBase = await buildOrderAmountsBase(
      {
        subtotal: o.subtotal,
        totalPrice: o.totalPrice,
        refunded: o.refunded,
        netRevenue: o.netRevenue ?? orderNetRevenue(o),
        cogs: manualCogs ?? o.cogs,
        shipping: o.shipping,
        fees: o.fees,
      },
      currency,
      baseCurrency,
      new Date(o.orderDate),
      tz,
      manualCogs,
    );
    const $set: Record<string, unknown> = { amountsBase };
    for (const [i, line] of (o.refundLines ?? []).entries()) {
      const refundDay = dateKeyInTimezone(new Date(line.refundedAt), tz);
      await requireRealRate(currency, refundDay);
      const { amountBase } = await convertToBaseCurrency(
        line.amount ?? 0,
        currency,
        baseCurrency,
        refundDay,
      );
      $set[`refundLines.${i}.amountBase`] = amountBase;
    }
    ops.push({ updateOne: { filter: { _id: o._id }, update: { $set } } });
  }
  if (ops.length) await Order.bulkWrite(ops, { ordered: false });
  return ops.length;
}

/**
 * A moeda da loja só se lia ao ligar a loja. Se entretanto mudou na Shopify, refaz a
 * conversão do que já está gravado. A moeda nova grava-se no fim, para que uma falha
 * a meio volte a tentar na sincronização seguinte.
 */
export async function applyShopCurrency(
  store: StoreDoc,
  shopCurrency: string | null | undefined,
  domain: string,
  accessToken: string,
): Promise<string | null> {
  const next = currencyToApply(store.currency, shopCurrency);
  if (!next) return null;

  await connectToDatabase();
  const updated = { ...store, currency: next } as StoreDoc;
  await reconvertStoreOrders(updated, next);
  // Sem `since`: as taxas estimadas dependem da moeda da loja e refazem-se todas.
  await applyOrderFeesFromShopify(updated, domain, accessToken, { strict: true });
  await ProductCost.updateMany({ storeId: store._id }, { $set: { currency: next } });
  await Store.updateOne({ _id: store._id }, { $set: { currency: next } });
  try {
    await reconcileDailyMetricsForStore(String(store._id));
    invalidateWorkspaceMetricsCache(String(store.workspaceId));
  } catch (e) {
    console.error("[sync] resumos diários após mudar a moeda", e);
  }
  return next;
}
