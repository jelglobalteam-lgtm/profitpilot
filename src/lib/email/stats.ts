import "server-only";
import type { Types } from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import {
  buildBoard,
  CHECKOUTS_QUERY,
  EMAIL_DAYS,
  EMAIL_ORDERS_QUERY,
  EMAIL_SENDS_API_VERSION,
  EMAIL_SENDS_QUERY,
  EMAIL_VISITS_QUERY,
  emailWarnings,
  orderMoney,
  orderNumber,
  parseCheckouts,
  parseOrders,
  parseSends,
  parseVisits,
  type EmailBoard,
  type EmailWarning,
} from "@/lib/email/flows-core";
import { runShopifyQL } from "@/lib/shopify-analytics";
import { canAccessStore } from "@/lib/store-access";
import { activeStoreQueryForUser, requireStoreForUser } from "@/lib/store-scope";
import type { PeriodInput } from "@/lib/period";
import { addDaysToDateKey, dateKeyInTimezone, dayKeysBetweenInTimezone, normalizeStoreTimezone, resolvePeriodForStore } from "@/lib/store-timezone";
import { EmailStoreStats } from "@/models/EmailStoreStats";
import { Order } from "@/models/Order";
import { Store } from "@/models/Store";
import { Workspace } from "@/models/Workspace";

/** Lê os 90 dias de emails da loja na Shopify, só leitura. Nunca falha: um erro aqui não pode parar a atualização das vendas. */
export async function syncEmailStats(storeId: string): Promise<void> {
  try {
    await connectToDatabase();
    const store = await Store.findById(storeId).select("workspaceId platform credentials shopDomain");
    if (!store || store.platform !== "shopify") return;
    const key = { storeId: store._id };
    const workspaceId = store.workspaceId;
    try {
      const [visits, orders, checkouts] = await runShopifyQL(store, [EMAIL_VISITS_QUERY, EMAIL_ORDERS_QUERY, CHECKOUTS_QUERY]);
      await EmailStoreStats.updateOne(
        key,
        { $set: { workspaceId, visits: parseVisits(visits?.rows), orders: parseOrders(orders?.rows), checkouts: parseCheckouts(checkouts?.rows), readAt: new Date(), error: "" } },
        { upsert: true },
      );
      // À parte: se a Shopify recusar os envios, as visitas e as vendas ficam na mesma.
      try {
        const [sends] = await runShopifyQL(store, [EMAIL_SENDS_QUERY], EMAIL_SENDS_API_VERSION);
        await EmailStoreStats.updateOne(key, { $set: { sends: parseSends(sends?.rows), sendsError: "" } });
      } catch (e) {
        await EmailStoreStats.updateOne(key, { $set: { sendsError: e instanceof Error ? e.message : "Falha a ler os envios na Shopify." } });
      }
    } catch (e) {
      // Fica o que já estava guardado, com a data da última leitura boa.
      await EmailStoreStats.updateOne(key, { $set: { workspaceId, error: e instanceof Error ? e.message : "Falha a ler os emails na Shopify." } }, { upsert: true });
    }
  } catch (e) {
    console.error("[sync] emails", e);
  }
}

/** O botão da página: lê já os emails desta loja, sem esperar pela atualização da noite. */
export async function refreshEmailStats(user: CurrentUser, storeId: string): Promise<void> {
  await connectToDatabase();
  const store = await requireStoreForUser(user, storeId, "platform");
  if (store.platform !== "shopify") throw new Error("Só para lojas Shopify.");
  const started = new Date();
  await syncEmailStats(storeId);
  const s = await EmailStoreStats.findOne({ storeId: store._id }).select("readAt error").lean();
  if (s?.error) throw new Error(`A leitura na Shopify falhou: ${s.error}`);
  if (!s?.readAt || new Date(s.readAt) < started) throw new Error("A leitura na Shopify falhou. Tente outra vez.");
}

type StoreLike = { _id: Types.ObjectId; ianaTimezone?: string | null };

/** O dia da leitura, e não o de hoje: com dados velhos, os dias que faltam não são dias sem visitas. */
const readDay = (readAt: Date, store: StoreLike) => dateKeyInTimezone(new Date(readAt), normalizeStoreTimezone(store.ianaTimezone));

export async function emailWarningsByStore<S extends StoreLike>(stores: readonly S[]): Promise<{ store: S; warnings: EmailWarning[] }[]> {
  const stats = await EmailStoreStats.find({ storeId: { $in: stores.map((s) => s._id) }, readAt: { $ne: null } }).select("storeId visits checkouts sends readAt").lean();
  return stores.flatMap((store) => {
    const s = stats.find((x) => String(x.storeId) === String(store._id));
    const warnings = s?.readAt ? emailWarnings(s.visits, s.checkouts, readDay(s.readAt, store), s.sends) : [];
    return warnings.length ? [{ store, warnings }] : [];
  });
}

export type StoreEmails = { id: string; name: string; readAt: string | null; error: string; sendsError: string; board: EmailBoard; warnings: EmailWarning[]; dailyCost: boolean; /** Primeiro dia guardado, se o período pedido começa antes. */ startsAt: string | null };

export async function loadEmailBoards(user: CurrentUser, storeId: string | null, input: PeriodInput): Promise<{ currency: string; stores: StoreEmails[] }> {
  await connectToDatabase();
  const query = activeStoreQueryForUser(user, { platform: "shopify" });
  if (storeId) {
    if (!canAccessStore(user.storeAccess, storeId)) return { currency: "EUR", stores: [] };
    query._id = storeId;
  }
  const [stores, workspace] = await Promise.all([
    Store.find(query).select("name ianaTimezone cogsMode").sort({ name: 1 }).lean(),
    Workspace.findById(user.workspaceId).select("baseCurrency").lean(),
  ]);
  const stats = await EmailStoreStats.find({ storeId: { $in: stores.map((s) => s._id) } }).lean();
  const list = await Promise.all(
    stores.map(async (store): Promise<StoreEmails> => {
      const s = stats.find((x) => String(x.storeId) === String(store._id));
      const today = s?.readAt ? readDay(s.readAt, store) : null;
      const tz = normalizeStoreTimezone(store.ianaTimezone);
      const period = resolvePeriodForStore(input, tz);
      const wanted = new Set(period.specificDates?.length ? period.specificDates : dayKeysBetweenInTimezone(period.start, period.end, tz));
      const inPeriod = (day: string) => wanted.has(day);
      const first = today ? addDaysToDateKey(today, -EMAIL_DAYS, "UTC") : null;
      const ids = (s?.orders ?? []).filter((o) => inPeriod(o.day)).map((o) => o.orderId);
      const docs = ids.length
        ? await Order.find({ storeId: store._id, shopifyId: { $in: ids.flatMap((id) => [id, `gid://shopify/Order/${id}`]) } })
            .select("shopifyId netRevenue cogs fees manualCogs amountsBase")
            .lean()
        : [];
      const money = new Map(docs.map((o) => [orderNumber(o.shopifyId), orderMoney(o, store.cogsMode)]));
      return {
        id: String(store._id),
        name: store.name,
        readAt: s?.readAt ? new Date(s.readAt).toISOString() : null,
        error: s?.error ?? "",
        sendsError: s?.sendsError ?? "",
        board: buildBoard(s?.visits ?? [], s?.orders ?? [], money, inPeriod, s?.sends),
        warnings: today && s ? emailWarnings(s.visits, s.checkouts, today, s.sends) : [],
        dailyCost: store.cogsMode === "day",
        startsAt: first && [...wanted].some((d) => d < first) ? first : null,
      };
    }),
  );
  return { currency: workspace?.baseCurrency ?? "EUR", stores: list };
}
