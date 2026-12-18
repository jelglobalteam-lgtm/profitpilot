import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canAccessStore } from "@/lib/store-access";
import { PrecosBerClient } from "./precos-ber-client";

export const metadata: Metadata = { title: "Preços por BER" };

export default async function PrecosBerPage({
  searchParams,
}: {
  searchParams: Promise<{ store?: string }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store } = await searchParams;
  if (store && !canAccessStore(user.storeAccess, store)) redirect("/dashboard");
  return <PrecosBerClient storeId={store ?? null} />;
}
