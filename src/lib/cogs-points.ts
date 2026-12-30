import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import type { CostPoint } from "@/lib/cogs-variant-history";
import { connectToDatabase } from "@/lib/db";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { CogsHistory } from "@/models/CogsHistory";
import { Store } from "@/models/Store";

export type CostRead = {
  stores: { _id: mongoose.Types.ObjectId; name: string; displayUrl?: string; shopDomain?: string }[];
  /** Histórico de custos de cada produto dessas lojas, pela ordem em que se gravou. productCostHistory põe-no por datas e, com a mesma data, vale essa ordem. */
  points: Map<string, CostPoint[]>;
};

/**
 * As lojas visíveis e o histórico de custos dos seus produtos. As cotações e as mudanças de custo usam o mesmo: lê-se uma vez, e
 * junto por produto, porque os nomes dos campos repetidos em cada registo pesavam mais do que os valores.
 */
export async function loadCosts(user: Pick<CurrentUser, "workspaceId" | "storeAccess">, storeId?: string | null): Promise<CostRead> {
  await connectToDatabase();
  const storeQuery = activeStoreQueryForUser(user);
  if (storeId && mongoose.isValidObjectId(storeId)) storeQuery._id = new mongoose.Types.ObjectId(storeId);
  const stores = await Store.find(storeQuery).select("name displayUrl shopDomain").lean<CostRead["stores"]>();
  if (stores.length === 0) return { stores, points: new Map() };
  const rows = await CogsHistory.aggregate<{ _id: string; p: { v?: string | null; c: number; f: Date }[] }>([
    { $match: { storeId: { $in: stores.map((s) => s._id) }, productId: { $nin: [null, ""] } } },
    { $group: { _id: "$productId", p: { $push: { v: "$variantId", c: "$cost", f: "$effectiveFrom" } } } },
    // Pela ordem em que se gravaram: há custos com a mesma data (1970, «desde sempre»), e com outro índice a base de dados trocava-os.
  ]).hint({ $natural: 1 });
  return { stores, points: new Map(rows.map((r) => [r._id, r.p.map((x): CostPoint => ({ cost: x.c, from: new Date(x.f), variantId: x.v ?? null }))])) };
}
