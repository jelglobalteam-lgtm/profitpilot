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
import { appliesAutoEuCustomsFees } from "@/lib/cogs-modes";
import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { resolveEuCustomsFeeOrderScope } from "@/lib/eu-customs-fee-scope";
import { convertToBaseCurrency } from "@/lib/fx";
import { failedUpsellLines } from "@/lib/order-removed-lines";
import { WebhookEvent } from "@/models/WebhookEvent";
import { AdAccount } from "@/models/AdAccount";
import { getBaseCurrency } from "@/lib/manual-cogs";
import type { CogsMode } from "@/lib/cogs-modes";
import type { PeriodInput } from "@/lib/period";
import {
  computeBerAnalysis,
  orderPaysEuFee,
  type BerAnalysis,
  type BerAnalysisLineInput,
  type BerUnassigned,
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
  /** Encomendas com a taxa de pagamento ainda estimada (a real chega depois). */
  ordersWithEstimatedFees: number;
  /** Artigos que saíram de encomendas sem reembolso (venda extra que falhou). */
  failedUpsells: { orders: number; units: number; value: number };
  /** Moeda das vendas quando não é a que está nas definições da loja. */
  correctedCurrency: string | null;
  /** Hoje faz parte do período e o gasto de hoje está a zero. */
  todayWithoutAdSpend: boolean;
  /** As encomendas chegam sozinhas (avisos da Shopify nas últimas 48 h). */
  ordersLive: boolean;
  /** Última leitura das encomendas e do gasto em anúncios (ISO). */
  ordersReadAt: string | null;
  adsReadAt: string | null;
  adsReadFailing: boolean;
};

type LeanLine = {
  productId?: string | null;
  variantId?: string | null;
  title?: string | null;
  quantity?: number | null;
  unitPrice?: number | null;
  unitCost?: number | null;
};

const ORDERS_LIVE_MS = 48 * 60 * 60_000;

function memoByKey<T>(load: (key: string) => Promise<T>): (key: string) => Promise<T> {
  const cache = new Map<string, Promise<T>>();
  return (key) => {
    let hit = cache.get(key);
    if (!hit) cache.set(key, (hit = load(key)));
    return hit;
  };
}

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
      "orderDate currency financialStatus fulfillmentStatus cancelledAt shippingCountryCode lineItems removedLines netRevenue totalPrice subtotal refunded fees feesSource cogs manualCogs amountsBase",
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

  const euScope = appliesAutoEuCustomsFees(cogsMode)
    ? resolveEuCustomsFeeOrderScope(store.analyticsSessionCountry)
    : "none";
  const euFeeOf = memoByKey(async (dayKey) => {
    const eur = euCustomsFeePerOrderEurForDay(dayKey);
    return (await convertToBaseCurrency(eur, "EUR", currency, dayKey)).amountBase;
  });
  // Há lojas guardadas numa moeda que não é a das vendas: a conversão feita na
  // sincronização usa a errada. Aqui conta a moeda de cada encomenda.
  const storeCurrency = (store.currency ?? "").toUpperCase();
  const rateOf = memoByKey(async (key) => {
    const [from, dayKey] = key.split("|") as [string, string];
    try {
      return (await convertToBaseCurrency(1, from, currency, dayKey)).fxRate;
    } catch {
      return null;
    }
  });

  const lines: BerAnalysisLineInput[] = [];
  const unassigned: BerUnassigned = { orders: 0, revenue: 0, productCost: 0, euFee: 0, paymentFees: 0 };
  const failedUpsells = { orders: 0, units: 0, value: 0 };
  let ordersWithEstimatedFees = 0;
  let correctedCurrency: string | null = null;

  for (const o of orders) {
    const items = ((o.lineItems ?? []) as LeanLine[]).filter((li) => (li.quantity ?? 0) > 0);
    const dayKey = dateKeyInTimezone(new Date(o.orderDate), tz);

    let fx = orderFxRate(o);
    let fix = 1;
    const orderCurrency = (o.currency ?? storeCurrency).toUpperCase();
    if (orderCurrency !== storeCurrency) {
      const rate = await rateOf(`${orderCurrency}|${dayKey}`);
      if (rate != null && fx > 0) {
        fix = rate / fx;
        fx = rate;
        correctedCurrency = orderCurrency;
      }
    }

    const units = items.reduce((s, li) => s + (li.quantity ?? 0), 0);
    const storeBasis = items.reduce((s, li) => s + (li.unitPrice ?? 0) * (li.quantity ?? 0), 0);
    const lineCostStore = items.reduce((s, li) => s + (li.unitCost ?? 0) * (li.quantity ?? 0), 0);
    const paidBase = orderNetRevenueBase(o) * fix;
    // As taxas reais já foram convertidas a partir da moeda em que a Shopify as cobra.
    const feesBase = orderFeesBase(o) * (o.feesSource === "real" ? 1 : fix);
    const cogsBase = orderCogsBase(o) * (o.manualCogs != null ? 1 : fix);
    const euBase = orderPaysEuFee(o, dayKey, euScope) ? await euFeeOf(dayKey) : 0;

    if (o.feesSource !== "real") ordersWithEstimatedFees += 1;
    const failed = failedUpsellLines(o);
    if (failed.units > 0) {
      failedUpsells.orders += 1;
      failedUpsells.units += failed.units;
      failedUpsells.value += failed.value * fx;
    }

    if (units <= 0) {
      unassigned.orders += 1;
      unassigned.revenue += paidBase;
      unassigned.productCost += cogsBase;
      unassigned.euFee += euBase;
      unassigned.paymentFees += feesBase;
      continue;
    }

    for (const li of items) {
      const qty = li.quantity ?? 0;
      const listStore = (li.unitPrice ?? 0) * qty;
      const share = storeBasis > 0 ? listStore / storeBasis : qty / units;
      const costStore = (li.unitCost ?? 0) * qty;
      const current = li.variantId ? currentPrices.get(li.variantId) : undefined;
      lines.push({
        key: li.productId || li.title || "(sem nome)",
        title: li.title || "(sem nome)",
        units: qty,
        unitsMissingCost: (li.unitCost ?? 0) > 0 ? 0 : qty,
        paidRevenue: paidBase * share,
        currentListRevenue: (current ?? li.unitPrice ?? 0) * qty * fx,
        productCost: lineCostStore > 0 ? cogsBase * (costStore / lineCostStore) : costStore * fx,
        euFee: (euBase * qty) / units,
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

  const lastSpend = adSpend
    ? null
    : await ManualAdSpend.findOne({ storeId: store._id, amount: { $gt: 0 } })
        .sort({ dateKey: -1 })
        .select("amount extraFee")
        .lean();

  const analysis = computeBerAnalysis({
    lines,
    unassigned,
    orders: orders.length,
    adSpend,
    agencyFee,
    usualAgencyRate: lastSpend?.amount ? (lastSpend.extraFee ?? 0) / lastSpend.amount : 0,
  });

  const [ad, lastWebhook] = await Promise.all([
    AdAccount.findOne({ storeId: store._id, deletedAt: null })
      .sort({ lastSyncAt: -1 })
      .select("lastSyncAt status")
      .lean(),
    WebhookEvent.findOne({ storeId: store._id }).sort({ processedAt: -1 }).select("processedAt").lean(),
  ]);
  const webhookAt = lastWebhook?.processedAt ? new Date(lastWebhook.processedAt).getTime() : 0;
  const syncAt = store.lastSyncAt ? new Date(store.lastSyncAt).getTime() : 0;
  const ordersReadAt = Math.max(webhookAt, syncAt);
  const today = dateKeyInTimezone(new Date(), tz);

  return {
    ...analysis,
    storeName: store.name,
    currency,
    periodLabel: period.label,
    dayCount: dayKeys.length,
    daysWithoutAdSpend: dayKeys.filter((k) => k <= today && !daysWithAd.has(k)).length,
    costsByProductAvailable: cogsMode === "shopify" || cogsMode === "variant",
    ordersWithEstimatedFees,
    failedUpsells,
    correctedCurrency,
    todayWithoutAdSpend:
      dayKeys.includes(today) && !adRows.some((r) => r.dateKey === today && (r.amount ?? 0) > 0),
    ordersLive: webhookAt > Date.now() - ORDERS_LIVE_MS,
    ordersReadAt: ordersReadAt ? new Date(ordersReadAt).toISOString() : null,
    adsReadFailing: ad?.status === "error",
    adsReadAt: ad?.lastSyncAt ? new Date(ad.lastSyncAt).toISOString() : null,
  };
}
