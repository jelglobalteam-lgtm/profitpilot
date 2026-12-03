import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { Store } from "@/models/Store";
import { listBuilds } from "@/lib/collection-build/views";
import { MontagemIndexClient } from "./montagem-index-client";

export const metadata: Metadata = { title: "Montagem de coleções · Operação" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function MontagemIndexPage() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  await connectToDatabase();
  const stores = await Store.find({ ...activeStoreQueryForUser(user), platform: "shopify" })
    .select("name")
    .sort({ name: 1 })
    .lean();
  const rows = await listBuilds(user);
  return (
    <MontagemIndexClient
      rows={rows}
      stores={stores.map((s) => ({ id: String(s._id), name: s.name }))}
      canEdit={roleRank(user.role) >= roleRank("editor")}
    />
  );
}
