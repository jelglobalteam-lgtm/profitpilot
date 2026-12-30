import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import type { CurrentUser } from "@/lib/auth";
import { loadCosts } from "@/lib/cogs-points";
import { Order } from "@/models/Order";
import { CsQuote, type CsQuoteDoc } from "@/models/CsQuote";
import { ProductCatalog } from "@/models/ProductCatalog";
import { observedDiffers, productCostHistory } from "@/lib/cogs-variant-history";

export type CogsChangeView = {
  productId: string;
  storeName: string;
  title: string;
  link: string;
  currency: string;
  units: number;
  /** COGS registado na app e desde quando. */
  registered: number | null;
  registeredAt: string | null;
  /** COGS anterior ao registado (se a app o alterou). */
  previous: number | null;
  previousAt: string | null;
  /** Último preço visto no PrimeFlow ou numa fatura. */
  observed: number | null;
  observedAt: string | null;
  /** Preço novo e antigo usados para comparar. */
  from: number;
  to: number;
  changedAt: string;
  increase: boolean;
  review: { status: "perguntado" | "aceite"; at: string } | null;
  /** Precisa de ação do Emanuel: aumento ainda não perguntado nem aceite. */
  alert: boolean;
};

const EPS = 0.004;
const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);

/** Produtos (com qualquer número de vendas) cujo preço pago difere do COGS registado, ou cujo COGS registado mudou. */
export async function loadCogsChanges(
  user: Pick<CurrentUser, "workspaceId" | "storeAccess">,
  storeId?: string | null,
  /** A mesma leitura das cotações, se quem chama já a está a fazer. */
  costs = loadCosts(user, storeId),
): Promise<CogsChangeView[]> {
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const { stores, points } = await costs;
  const storeIds = stores.map((s) => s._id);
  if (storeIds.length === 0) return [];
  const quotes = await CsQuote.find({ workspaceId: wid, deletedAt: null }).lean<CsQuoteDoc[]>();
  const history = new Map([...points].map(([id, p]) => [id, productCostHistory(p)]));
  // Só um custo que mudou ou um preço visto por fora pode dar uma linha: as vendas dos outros produtos não se leem.
  const candidates = [...new Set([...quotes.filter((q) => q.observed?.length).map((q) => q.productId), ...[...history].filter(([, h]) => h.lastChange).map(([id]) => id)])].filter(Boolean);
  if (candidates.length === 0) return [];
  const sold = await Order.aggregate<{ _id: string; storeId: mongoose.Types.ObjectId; title: string; units: number; cost: number }>([
    { $match: { workspaceId: wid, storeId: { $in: storeIds }, cancelledAt: null, "lineItems.productId": { $in: candidates } } },
    { $unwind: "$lineItems" },
    { $match: { "lineItems.productId": { $in: candidates } } },
    { $sort: { orderDate: 1 } },
    {
      $group: {
        _id: "$lineItems.productId",
        storeId: { $last: "$storeId" },
        title: { $last: "$lineItems.title" },
        units: { $sum: "$lineItems.quantity" },
        cost: { $last: "$lineItems.unitCost" },
      },
    },
  ]);
  const productIds = sold.map((s) => s._id);
  const catalog = await ProductCatalog.find({ storeId: { $in: storeIds }, productId: { $in: productIds } })
    .select("productId handle")
    .lean<{ productId: string; handle?: string | null }[]>();
  const quoteBy = new Map(quotes.map((q) => [q.productId, q]));
  const handleBy = new Map(catalog.filter((c) => c.handle).map((c) => [c.productId, c.handle as string]));
  const host = new Map(
    stores.map((s) => [String(s._id), (s.displayUrl || s.shopDomain || "").replace(/^https?:\/\//, "").replace(/\/+$/, "")]),
  );
  const storeName = new Map(stores.map((s) => [String(s._id), s.name]));

  const out: CogsChangeView[] = [];
  for (const s of sold) {
    const q = quoteBy.get(s._id);
    const hist = history.get(s._id) ?? productCostHistory([]);
    const change = hist.lastChange;
    const registered = hist.current ?? q?.currentCogs ?? (s.cost || null);
    const obs = q?.observed?.length ? q.observed[q.observed.length - 1] : null;
    const obsDiffers = observedDiffers(obs ? { price: obs.price, at: new Date(obs.at) } : null, hist, registered);
    if (!obsDiffers && !change) continue;
    const from = obsDiffers ? (registered as number) : (change as { from: number }).from;
    const to = obsDiffers ? (obs as { price: number }).price : (change as { to: number }).to;
    const changedAt = obsDiffers ? new Date((obs as { at: Date }).at) : (change as { at: Date }).at;
    const increase = to > from + EPS;
    const rev = q?.cogsReview ?? null;
    const reviewed = !!rev && new Date(rev.at) >= changedAt && (!obsDiffers || rev.price == null || Math.abs(rev.price - to) < EPS);
    const sid = String(s.storeId);
    const handle = handleBy.get(s._id);
    out.push({
      productId: s._id,
      storeName: storeName.get(sid) ?? "—",
      title: q?.title || s.title || s._id,
      link: q?.link || (handle && host.get(sid) ? `https://${host.get(sid)}/products/${handle}` : ""),
      currency: q?.currency ?? "EUR",
      units: s.units,
      registered,
      registeredAt: iso(change?.at ?? hist.currentAt),
      previous: change?.from ?? null,
      previousAt: null,
      observed: obs ? obs.price : null,
      observedAt: iso(obs?.at),
      from,
      to,
      changedAt: changedAt.toISOString(),
      increase,
      review: rev && reviewed ? { status: rev.status as "perguntado" | "aceite", at: new Date(rev.at).toISOString() } : null,
      alert: increase && !reviewed,
    });
  }
  return out.sort((a, b) => Number(b.alert) - Number(a.alert) || b.changedAt.localeCompare(a.changedAt));
}
