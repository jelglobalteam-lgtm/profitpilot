import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PerformanceClient } from "@/app/(app)/agencia/performance-client";
import { getCurrentUser } from "@/lib/auth";
import { agencyAccess, loadPerformance } from "@/lib/agency/views";

export const metadata: Metadata = { title: "Performance · Agência" };
export const dynamic = "force-dynamic";
// Mudar o estado da loja altera as campanhas uma a uma.
export const maxDuration = 300;

type Search = Promise<Record<string, string | string[] | undefined>>;

export default async function AgencyPerformancePage({ searchParams }: { searchParams: Search }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const q = await searchParams;
  const one = (k: string) => (typeof q[k] === "string" ? q[k] : null);
  const view = await loadPerformance(user, one("store"), { period: one("period"), from: one("from"), to: one("to"), dates: one("dates") });
  return <PerformanceClient view={view} access={agencyAccess(user)} />;
}
