import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { Store } from "@/models/Store";
import { ProductReference } from "@/models/ProductReference";
import { listBuilds } from "@/lib/collection-build/views";
import { MontagemIndexClient } from "./montagem-index-client";

export const metadata: Metadata = { title: "Montagem de coleções · Operação" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function MontagemIndexPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await connectToDatabase();
  const [stores, rows] = await Promise.all([
    Store.find({ ...activeStoreQueryForUser(user), platform: "shopify" }).select("name").sort({ name: 1 }).lean(),
    listBuilds(user),
  ]);
  const refs = await ProductReference.find({
    workspaceId: user.workspaceId,
    storeId: { $in: stores.map((s) => s._id) },
    deletedAt: null,
  })
    .select("storeId state note originalName width height createdAt usedAt")
    .sort({ createdAt: -1 })
    .limit(600)
    .lean();
  return (
    <MontagemIndexClient
      rows={rows}
      stores={stores.map((s) => ({ id: String(s._id), name: s.name }))}
      refs={refs.map((r) => ({
        id: String(r._id),
        storeId: String(r.storeId),
        state: r.state as "new" | "used" | "discarded",
        note: r.note ?? "",
        originalName: r.originalName ?? "",
        width: r.width ?? 0,
        height: r.height ?? 0,
        createdAt: new Date(r.createdAt).toISOString(),
        usedAt: r.usedAt ? new Date(r.usedAt).toISOString() : null,
      }))}
      canEdit={roleRank(user.role) >= roleRank("editor")}
    />
  );
}
