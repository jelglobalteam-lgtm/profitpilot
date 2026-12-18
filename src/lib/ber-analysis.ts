import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { Order } from "@/models/Order";
import { PriceHistory } from "@/models/PriceHistory";
import { ManualAdSpend } from "@/models/ManualAdSpend";
import { NON_ARCHIVED_STORE_FILTER } from "@/lib/store-scope";
import { mergePaidOrderFilter } from "@/lib/order-financial-status";
import {
  dateKeyInTimezone,
  dayKeysBetweenInTimezone,
  normalizeStoreTimezone,
  orderDateMatchInTimezone,
  resolvePeriodForStore,
} from "@/lib/store-timezone";
import {
  orderCogsBase,
  orderFeesBase,
  orderFxRate,
  orderNetRevenueBase,
} from "@/lib/order-money";
import { appliesEuCategoryFees, sumEuCategoryFeesByDay } from "@/lib/eu-category-fees";
import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { storesWithEuTax } from "@/lib/store-eu-tax";
import { AdAccount } from "@/models/AdAccount";
import { getBaseCurrency } from "@/lib/manual-cogs";
import type { CogsMode } from "@/lib/cogs-modes";
import type { PeriodInput } from "@/lib/period";
import {
  computeBerAnalysis,
  type BerAnalysis,
  type BerAnalysisLineInput,
} from "@/lib/ber-analysis-core";

export type StoreBerAnalysis = BerAnalysis & {
  storeName: string;
  currency: string;
  periodLabel: string;
  dayCount: number;
  /** Dias do período sem registo de gasto em anúncios. */
  daysWithoutAdSpend: number;
  /** Modos COGS por encomenda/dia não têm custo por produto. */
  costsByProductAvailable: boolean;
  /** Unidades vendidas sem custo de produto definido. */
  unitsMissingCost: number;
  euFeeApplied: boolean;
  /** Última leitura das encomendas e do gasto em anúncios (ISO). */
  lastSyncAt: string | null;
  adsSyncAt: string | null;
};

type LeanLine = {
  productId?: string | null;
  variantId?: string | null;
  title?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  unitCost?: number | null;
};

export async function buildStoreBerAnalysis(
  workspaceId: string,
  storeId: string,
  periodInput?: PeriodInput,
): Promise<StoreBerAnalysis | null> {
  await connectToDatabase();
  const wsId = new mongoose.Types.ObjectId(workspaceId);
  const store = await Store.findOne({
    _id: storeId,
    workspaceId: wsId,
    deletedAt: null,
    ...NON_ARCHIVED_STORE_FILTER,
  })
    .select("name currency ianaTimezone cogsMode lastSyncAt analyticsSessionCountry")
    .lean();
  if (!store) return null;

  const tz = normalizeStoreTimezone(store.ianaTimezone);
  const cogsMode = (store.cogsMode ?? "shopify") as CogsMode;
  const period = resolvePeriodForStore(periodInput, tz);
  const dayKeys = period.specificDates?.length
    ? [...period.specificDates].sort()
    : dayKeysBetweenInTimezone(period.start, period.end, tz);
  const currency = await getBaseCurrency(wsId);

  const orders = await Order.find(
    mergePaidOrderFilter({
      storeId: store._id,
      ...orderDateMatchInTimezone(period, tz),
    }),
  )
    .select(
      "orderDate lineItems netRevenue totalPrice subtotal refunded discounts fees cogs manualCogs amountsBase",
    )
    .lean();

  // Preço anunciado hoje (versão de preço em vigor) por variante vendida.
  const variantIds = [
    ...new Set(
      orders.flatMap((o) =>
        (o.lineItems ?? [])
          .map((li) => li.variantId)
          .filter((v): v is string => Boolean(v)),
      ),
    ),
  ];
  const currentPrices = new Map<string, number>();
  if (variantIds.length) {
    const rows = await PriceHistory.find({
      storeId: store._id,
      variantId: { $in: variantIds },
      effectiveTo: null,
    })
      .sort({ effectiveFrom: -1 })
      .select("variantId price")
      .lean();
    for (const r of rows) {
      if (!currentPrices.has(r.variantId)) currentPrices.set(r.variantId, r.price);
    }
  }

  // Taxa UE do dia (regra da app) repartida pelas unidades vendidas nesse dia.
  const euFeeApplied = appliesEuCategoryFees(cogsMode);
  const euByDay = euFeeApplied
    ? await sumEuCategoryFeesByDay(store._id, dayKeys)
    : new Map<string, number>();
  const paysEuTax = (await storesWithEuTax([store])).get(String(store._id)) ?? true;
  const unitsByDay = new Map<string, number>();
  for (const o of orders) {
    const key = dateKeyInTimezone(new Date(o.orderDate), tz);
    const units = (o.lineItems ?? []).reduce(
      (s, li) => s + Math.max(0, li.quantity ?? 0),
      0,
    );
    unitsByDay.set(key, (unitsByDay.get(key) ?? 0) + units);
  }

  const lines: BerAnalysisLineInput[] = [];
  let unitsMissingCost = 0;

  for (const o of orders) {
    const items = (o.lineItems ?? []) as LeanLine[];
    const fx = orderFxRate(o);
    const storeBasis = items.reduce(
      (s, li) => s + (li.unitPrice ?? 0) * (li.quantity ?? 0),
      0,
    );
    const lineCostStore = items.reduce(
      (s, li) => s + (li.unitCost ?? 0) * (li.quantity ?? 0),
      0,
    );
    const paidBase = orderNetRevenueBase(o);
    const feesBase = orderFeesBase(o);
    const cogsBase = orderCogsBase(o);
    const dayKey = dateKeyInTimezone(new Date(o.orderDate), tz);
    const dayUnits = unitsByDay.get(dayKey) ?? 0;
    const euPerUnit = dayUnits > 0 ? (euByDay.get(dayKey) ?? 0) / dayUnits : 0;

    for (const li of items) {
      const qty = li.quantity ?? 0;
      if (qty <= 0) continue;
      const listStore = (li.unitPrice ?? 0) * qty;
      const share =
        storeBasis > 0 ? listStore / storeBasis : 1 / Math.max(items.length, 1);
      const costStore = (li.unitCost ?? 0) * qty;
      if ((li.unitCost ?? 0) <= 0) unitsMissingCost += qty;
      const productCost =
        lineCostStore > 0 ? cogsBase * (costStore / lineCostStore) : costStore * fx;
      const current = li.variantId ? currentPrices.get(li.variantId) : undefined;

      lines.push({
        key: li.productId || li.title || "(sem nome)",
        title: li.title || "(sem nome)",
        units: qty,
        paidRevenue: paidBase * share,
        listRevenueAtSale: listStore * fx,
        currentListRevenue: (current ?? li.unitPrice ?? 0) * qty * fx,
        productCost,
        euFee: euPerUnit * qty,
        ruleEuFee: paysEuTax ? euCustomsFeePerOrderEurForDay(dayKey) * qty : 0,
        paymentFees: feesBase * share,
      });
    }
  }

  const adRows = dayKeys.length
    ? await ManualAdSpend.find({ storeId: store._id, dateKey: { $in: dayKeys } })
        .select("dateKey amount extraFee")
        .lean()
    : [];
  const adSpend = adRows.length
    ? adRows.reduce((s, r) => s + (r.amount ?? 0), 0)
    : null;
  const agencyFee = adRows.reduce((s, r) => s + (r.extraFee ?? 0), 0);
  const daysWithAd = new Set(adRows.map((r) => r.dateKey));

  const analysis = computeBerAnalysis({
    lines,
    orders: orders.length,
    adSpend,
    agencyFee,
  });

  const ad = await AdAccount.findOne({ storeId: store._id, deletedAt: null, status: "active" })
    .sort({ lastSyncAt: -1 })
    .select("lastSyncAt")
    .lean();

  return {
    ...analysis,
    storeName: store.name,
    currency,
    periodLabel: period.label,
    dayCount: dayKeys.length,
    daysWithoutAdSpend: dayKeys.filter((k) => !daysWithAd.has(k)).length,
    costsByProductAvailable: cogsMode === "shopify" || cogsMode === "variant",
    unitsMissingCost,
    euFeeApplied,
    lastSyncAt: store.lastSyncAt ? new Date(store.lastSyncAt).toISOString() : null,
    adsSyncAt: ad?.lastSyncAt ? new Date(ad.lastSyncAt).toISOString() : null,
  };
}
