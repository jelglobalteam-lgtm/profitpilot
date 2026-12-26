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
import { isApiSpendDayClosed, yesterdayDateKey } from "@/lib/ad-spend-complete";
import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { resolveEuCustomsFeeOrderScope } from "@/lib/eu-customs-fee-scope";
import { priceEuFeeEur } from "@/lib/eu-price-fee";
import { convertToBaseCurrency } from "@/lib/fx";
import { failedUpsellLines } from "@/lib/order-removed-lines";
import { WebhookEvent } from "@/models/WebhookEvent";
import { AdAccount } from "@/models/AdAccount";
import { splitProtection } from "@/lib/shipping-protection";
import { getBaseCurrency } from "@/lib/manual-cogs";
import type { CogsMode } from "@/lib/cogs-modes";
import type { PeriodInput } from "@/lib/period";
import {
  computeBerAnalysis,
  orderPaysEuFee,
  type BerAnalysis,
  type BerAnalysisLineInput,
  type BerAnalysisTotals,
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
  /** Hoje faz parte do período e o gasto de hoje ainda não foi lido, ou foi lido há mais de uma hora. */
  todayAdsMissing: boolean;
  /** Ontem faz parte do período e o gasto de ontem ficou a meio: falta a leitura feita depois da meia-noite. */
  yesterdayAdsPartial: boolean;
  /** ROAS e lucro sem o dia de hoje, quando falta o gasto dele. null = o período é só hoje. */
  untilYesterday: Pick<BerAnalysisTotals, "roas" | "roasBreakEven" | "result" | "unitsMissingCost"> | null;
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

/** Depois disto, as vendas de hoje já vão à frente do gasto lido e o ROAS ficava alto demais. */
const TODAY_ADS_MAX_AGE_MS = 60 * 60_000;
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

  const today = dateKeyInTimezone(new Date(), tz);
  const priceEuFee = (await convertToBaseCurrency(await priceEuFeeEur(store), "EUR", currency, today)).amountBase;
  const emptyUnassigned = (): BerUnassigned => ({ orders: 0, protection: 0, revenue: 0, productCost: 0, euFee: 0, paymentFees: 0 });
  const lines: (BerAnalysisLineInput & { today: boolean })[] = [];
  const unassignedToday = emptyUnassigned();
  const unassignedBefore = emptyUnassigned();
  let ordersToday = 0;
  const failedUpsells = { orders: 0, units: 0, value: 0 };
  let ordersWithEstimatedFees = 0;
  let correctedCurrency: string | null = null;

  for (const o of orders) {
    // A proteção de envio não é produto: fica sem linha e a taxa da UE reparte-se só pelos artigos.
    const { goods: items, protectionValue } = splitProtection(
      ((o.lineItems ?? []) as LeanLine[]).filter((li) => (li.quantity ?? 0) > 0),
    );
    const dayKey = dateKeyInTimezone(new Date(o.orderDate), tz);
    const isToday = dayKey === today;
    if (isToday) ordersToday += 1;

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
      const unassigned = isToday ? unassignedToday : unassignedBefore;
      if (protectionValue > 0) unassigned.protection += paidBase;
      else unassigned.orders += 1;
      unassigned.revenue += paidBase;
      unassigned.productCost += cogsBase;
      unassigned.euFee += euBase;
      unassigned.paymentFees += feesBase;
      continue;
    }

    // A proteção não leva os descontos dos artigos: conta pelo preço dela, até ao que foi pago.
    const protectionPaid = Math.min(protectionValue * fx, Math.max(0, paidBase));
    const goodsPaid = paidBase - protectionPaid;
    const protectionFees = protectionPaid > 0 ? feesBase * (protectionPaid / paidBase) : 0;
    if (protectionPaid > 0) {
      const unassigned = isToday ? unassignedToday : unassignedBefore;
      unassigned.protection += protectionPaid;
      unassigned.revenue += protectionPaid;
      unassigned.paymentFees += protectionFees;
    }

    for (const li of items) {
      const qty = li.quantity ?? 0;
      const listStore = (li.unitPrice ?? 0) * qty;
      const share = storeBasis > 0 ? listStore / storeBasis : qty / units;
      const costStore = (li.unitCost ?? 0) * qty;
      const current = li.variantId ? currentPrices.get(li.variantId) : undefined;
      lines.push({
        today: isToday,
        key: li.productId || li.title || "(sem nome)",
        title: li.title || "(sem nome)",
        units: qty,
        unitsMissingCost: (li.unitCost ?? 0) > 0 ? 0 : qty,
        paidRevenue: goodsPaid * share,
        currentListRevenue: (current ?? li.unitPrice ?? 0) * qty * fx,
        productCost: lineCostStore > 0 ? cogsBase * (costStore / lineCostStore) : costStore * fx,
        euFee: (euBase * qty) / units,
        paymentFees: (feesBase - protectionFees) * share,
      });
    }
  }

  const adRows = dayKeys.length
    ? await ManualAdSpend.find({ storeId: store._id, dateKey: { $in: dayKeys } })
        .select("dateKey amount extraFee source updatedAt")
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

  const usualAgencyRate = lastSpend?.amount ? (lastSpend.extraFee ?? 0) / lastSpend.amount : 0;
  const analysis = computeBerAnalysis({
    lines,
    unassigned: {
      orders: unassignedToday.orders + unassignedBefore.orders,
      protection: unassignedToday.protection + unassignedBefore.protection,
      revenue: unassignedToday.revenue + unassignedBefore.revenue,
      productCost: unassignedToday.productCost + unassignedBefore.productCost,
      euFee: unassignedToday.euFee + unassignedBefore.euFee,
      paymentFees: unassignedToday.paymentFees + unassignedBefore.paymentFees,
    },
    orders: orders.length,
    adSpend,
    agencyFee,
    usualAgencyRate,
    priceEuFee,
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
  const adsAt = ad?.lastSyncAt ? new Date(ad.lastSyncAt).getTime() : 0;
  const todayRow = adRows.find((r) => r.dateKey === today);
  // Sem conta ligada o gasto é escrito à mão: conta o que lá estiver.
  const todayRead = ad
    ? todayRow != null && ad.status !== "error" && adsAt > Date.now() - TODAY_ADS_MAX_AGE_MS
    : (todayRow?.amount ?? 0) > 0;
  const todayAdsMissing = dayKeys.includes(today) && !todayRead;
  const yesterday = yesterdayDateKey(today);
  const yesterdayAdsPartial =
    ad != null &&
    dayKeys.includes(yesterday) &&
    !isApiSpendDayClosed(adRows.find((r) => r.dateKey === yesterday), today, tz);
  const pastRows = adRows.filter((r) => r.dateKey !== today);
  const past =
    todayAdsMissing && !yesterdayAdsPartial && dayKeys.some((k) => k < today)
      ? computeBerAnalysis({
          lines: lines.filter((l) => !l.today),
          unassigned: unassignedBefore,
          orders: orders.length - ordersToday,
          adSpend: pastRows.length ? pastRows.reduce((s, r) => s + (r.amount ?? 0), 0) : null,
          agencyFee: pastRows.reduce((s, r) => s + (r.extraFee ?? 0), 0),
          usualAgencyRate,
          priceEuFee,
        }).totals
      : null;

  return {
    ...analysis,
    storeName: store.name,
    currency,
    periodLabel: period.label,
    dayCount: dayKeys.length,
    daysWithoutAdSpend: dayKeys.filter((k) => (todayAdsMissing ? k < today : k <= today) && !daysWithAd.has(k)).length,
    costsByProductAvailable: cogsMode === "shopify" || cogsMode === "variant",
    ordersWithEstimatedFees,
    failedUpsells,
    correctedCurrency,
    todayAdsMissing,
    yesterdayAdsPartial,
    untilYesterday: past && {
      roas: past.roas,
      roasBreakEven: past.roasBreakEven,
      result: past.result,
      unitsMissingCost: past.unitsMissingCost,
    },
    ordersLive: webhookAt > Date.now() - ORDERS_LIVE_MS,
    ordersReadAt: ordersReadAt ? new Date(ordersReadAt).toISOString() : null,
    adsReadFailing: ad?.status === "error",
    adsReadAt: ad?.lastSyncAt ? new Date(ad.lastSyncAt).toISOString() : null,
  };
}
