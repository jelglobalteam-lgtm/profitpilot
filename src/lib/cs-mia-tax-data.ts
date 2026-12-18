import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CsInvoice } from "@/models/CsInvoice";
import { CsMiaChat } from "@/models/CsMiaChat";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { ManualAdSpend } from "@/models/ManualAdSpend";
import { Order } from "@/models/Order";
import { Store } from "@/models/Store";
import { NON_ARCHIVED_STORE_FILTER } from "@/lib/store-scope";
import { buildMiaTaxReport, type MiaTaxReport } from "@/lib/cs-mia-tax";
import { storesWithEuTax } from "@/lib/store-eu-tax";

/** Comissão da agência sobre o gasto posterior à última fatura registada. */
export type AgencyAccrual = {
  from: string | null;
  to: string | null;
  currency: string;
  stores: { name: string; spend: number; fee: number }[];
  spend: number;
  fee: number;
  lastInvoice: string | null;
};

const SHIPPED = new Set(["fulfilled", "partially_fulfilled"]);
const round2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;

async function loadStores(wid: mongoose.Types.ObjectId) {
  return Store.find({ workspaceId: wid, deletedAt: null, ...NON_ARCHIVED_STORE_FILTER })
    .select("name currency analyticsSessionCountry")
    .lean();
}

export async function loadMiaTaxReport(
  workspaceId: string,
): Promise<MiaTaxReport & { storeNames: Record<string, string> }> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const stores = await loadStores(wid);
  const [chat, coverage, orders, euTax] = await Promise.all([
    CsMiaChat.find({ workspaceId: wid, from: "mia", text: /WWLLY|All\s*left/i })
      .select("at text")
      .sort({ at: 1 })
      .lean<{ at: Date; text: string }[]>(),
    CsMiaCoverage.findOne({ workspaceId: wid }).select("coveredUntil").lean<{ coveredUntil: Date | null } | null>(),
    Order.find({ storeId: { $in: stores.map((s) => s._id) } })
      .select("storeId name orderDate fulfillmentStatus")
      .lean(),
    storesWithEuTax(stores),
  ]);
  const report = buildMiaTaxReport({
    lines: chat.map((c) => ({ at: new Date(c.at), text: c.text })),
    stores: stores.map((s) => ({ key: String(s._id), name: s.name, euTax: euTax.get(String(s._id)) ?? true })),
    orders: orders
      .map((o) => ({
        store: String(o.storeId),
        number: Number(String(o.name ?? "").replace(/\D/g, "")),
        date: new Date(o.orderDate),
        shipped: SHIPPED.has(o.fulfillmentStatus ?? ""),
      }))
      .filter((o) => o.number > 0),
    coveredUntil: coverage?.coveredUntil ?? null,
  });
  return { ...report, storeNames: Object.fromEntries(stores.map((s) => [String(s._id), s.name])) };
}

export async function loadAgencyAccrual(workspaceId: string): Promise<AgencyAccrual> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(workspaceId);
  const [last, stores] = await Promise.all([
    CsInvoice.findOne({ workspaceId: wid, deletedAt: null, kind: "agencia_google", periodTo: { $ne: null } })
      .sort({ periodTo: -1 })
      .select("number periodTo")
      .lean<{ number: string; periodTo: Date } | null>(),
    loadStores(wid),
  ]);
  const after = last ? new Date(last.periodTo).toISOString().slice(0, 10) : null;
  const rows = await ManualAdSpend.find({
    storeId: { $in: stores.map((s) => s._id) },
    ...(after ? { dateKey: { $gt: after } } : {}),
    inputAmount: { $gt: 0 },
  })
    .select("storeId dateKey inputAmount inputExtraFee inputCurrency")
    .sort({ dateKey: 1 })
    .lean();
  const byStore = new Map<string, { spend: number; fee: number }>();
  for (const r of rows) {
    const k = String(r.storeId);
    const cur = byStore.get(k) ?? { spend: 0, fee: 0 };
    cur.spend += r.inputAmount ?? 0;
    cur.fee += r.inputExtraFee || (r.inputAmount ?? 0) * 0.1;
    byStore.set(k, cur);
  }
  const list = [...byStore].map(([id, v]) => ({
    name: stores.find((s) => String(s._id) === id)?.name ?? "Loja",
    spend: round2(v.spend),
    fee: round2(v.fee),
  }));
  return {
    from: rows[0]?.dateKey ?? null,
    to: rows.at(-1)?.dateKey ?? null,
    currency: rows[0]?.inputCurrency ?? "USD",
    stores: list.sort((a, b) => b.spend - a.spend),
    spend: round2(list.reduce((s, x) => s + x.spend, 0)),
    fee: round2(list.reduce((s, x) => s + x.fee, 0)),
    lastInvoice: last?.number ?? null,
  };
}
