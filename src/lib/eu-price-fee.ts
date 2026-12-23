import "server-only";
import type { Types } from "mongoose";
import { euCustomsFeePerOrderEurForDay } from "@/lib/eu-category-fees-types";
import { isEuShippingCountry } from "@/lib/eu-customs-countries";
import { resolveEuCustomsFeeOrderScope } from "@/lib/eu-customs-fee-scope";
import { dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";
import { Order } from "@/models/Order";

/**
 * Taxa UE, em euros, que o preço de cada artigo tem de aguentar: conta inteira em cada unidade,
 * porque a encomenda pode levar um só artigo. Sem país definido na loja, decide o destino mais frequente.
 */
export async function priceEuFeeEur(store: {
  _id: Types.ObjectId;
  currency?: string | null;
  ianaTimezone?: string | null;
  analyticsSessionCountry?: string | null;
}): Promise<number> {
  const scope = resolveEuCustomsFeeOrderScope(store.analyticsSessionCountry);
  let pays = scope === "all_paid_orders";
  if (scope === "eu_shipping_only") {
    const [top] = await Order.aggregate<{ _id: string }>([
      { $match: { storeId: store._id, shippingCountryCode: { $nin: [null, ""] } } },
      { $group: { _id: "$shippingCountryCode", n: { $sum: 1 } } },
      { $sort: { n: -1 } },
      { $limit: 1 },
    ]);
    pays = top ? isEuShippingCountry(top._id) : (store.currency ?? "EUR").toUpperCase() !== "GBP";
  }
  return pays ? euCustomsFeePerOrderEurForDay(dateKeyInTimezone(new Date(), normalizeStoreTimezone(store.ianaTimezone))) : 0;
}
