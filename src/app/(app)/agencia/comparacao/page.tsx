import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CompareClient } from "@/app/(app)/agencia/comparacao/compare-client";
import { getCurrentUser } from "@/lib/auth";
import { agencyAccess, loadComparison } from "@/lib/agency/views";

export const metadata: Metadata = { title: "Comparação · Agência" };
export const dynamic = "force-dynamic";
// «Ver campanhas agora» lê a conta toda no Google.
export const maxDuration = 300;

export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store } = await searchParams;
  const data = await loadComparison(user, typeof store === "string" ? store : null);
  return <CompareClient key={data.store?.id ?? "todas"} {...data} access={agencyAccess(user)} />;
}
