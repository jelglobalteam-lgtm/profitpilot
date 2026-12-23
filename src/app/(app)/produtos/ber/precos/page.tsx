import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { canAccessStore } from "@/lib/store-access";
import { PriceRuleClient } from "./price-rule-client";

export const metadata: Metadata = { title: "Preços pela regra · Produtos" };

export default async function PriceRulePage({ searchParams }: { searchParams: Promise<{ store?: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const { store: storeId } = await searchParams;
  if (!storeId || !canAccessStore(user.storeAccess, storeId)) redirect("/dashboard");

  return (
    <Suspense fallback={null}>
      <PriceRuleClient key={storeId} storeId={storeId} />
    </Suspense>
  );
}
