import "server-only";
import mongoose from "mongoose";
import { Order } from "@/models/Order";
import { isEuShippingCountry } from "@/lib/eu-customs-countries";
import { resolveEuCustomsFeeOrderScope } from "@/lib/eu-customs-fee-scope";

type StoreLike = {
  _id: mongoose.Types.ObjectId;
  currency?: string | null;
  analyticsSessionCountry?: string | null;
};

/**
 * A loja paga a taxa UE da Mia? Definições (país das sessões) primeiro; depois o
 * país para onde mais se envia; sem vendas, só a moeda (GBP fica de fora).
 */
export async function storesWithEuTax(stores: StoreLike[]): Promise<Map<string, boolean>> {
  const rows = await Order.aggregate<{ _id: { s: mongoose.Types.ObjectId; c: string }; n: number }>([
    { $match: { storeId: { $in: stores.map((s) => s._id) }, shippingCountryCode: { $nin: [null, ""] } } },
    { $group: { _id: { s: "$storeId", c: "$shippingCountryCode" }, n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);
  const top = new Map<string, string>();
  for (const r of rows) {
    const k = String(r._id.s);
    if (!top.has(k)) top.set(k, r._id.c);
  }
  return new Map(
    stores.map((s) => {
      const id = String(s._id);
      const scope = resolveEuCustomsFeeOrderScope(s.analyticsSessionCountry);
      if (scope !== "eu_shipping_only") return [id, scope === "all_paid_orders"];
      const country = top.get(id);
      if (country) return [id, isEuShippingCountry(country)];
      return [id, (s.currency ?? "EUR").toUpperCase() !== "GBP"];
    }),
  );
}
