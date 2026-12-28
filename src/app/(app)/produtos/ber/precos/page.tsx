import type { Metadata } from "next";
import { Suspense } from "react";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { storeActiveInFinancialPeriod } from "@/lib/operation-filters";
import { periodFromSearchParams } from "@/lib/period";
import { scopeQueryFromInput } from "@/lib/scope-query";
import { canAccessStore } from "@/lib/store-access";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { Store } from "@/models/Store";
import { PriceRuleClient } from "./price-rule-client";
import { PriceStoreChooser } from "./price-store-chooser";

export const metadata: Metadata = { title: "Preços pela regra · Produtos" };

export default async function PriceRulePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const query = await searchParams;
  // Um parâmetro repetido na ligação chega como lista: vale o primeiro.
  const first = (key: string) => [query[key]].flat()[0];
  const storeId = first("store");
  if (storeId) {
    if (!canAccessStore(user.storeAccess, storeId)) redirect("/dashboard");
    return (
      <Suspense fallback={null}>
        <PriceRuleClient key={storeId} storeId={storeId} />
      </Suspense>
    );
  }

  // «Todas as lojas»: os preços são de uma loja, por isso pergunta-se qual. As mesmas lojas do seletor do topo.
  await connectToDatabase();
  const docs = await Store.find(activeStoreQueryForUser(user))
    .select("name operationStatus operationKilledAt")
    .sort({ name: 1 })
    .lean();
  const period = { period: first("period"), from: first("from"), to: first("to"), dates: first("dates") };
  const { start, end, specificDates } = periodFromSearchParams(period);
  const stores = docs
    .filter((s) => storeActiveInFinancialPeriod(s, { start, end, specificDates }))
    .map((s) => ({
      name: s.name,
      href: `/produtos/ber/precos?${scopeQueryFromInput({ ...period, store: String(s._id) })}`,
    }));
  return <PriceStoreChooser stores={stores} />;
}
