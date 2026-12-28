import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { CompetitorsClient } from "@/app/(app)/agencia/concorrentes/competitors-client";
import { getCurrentUser } from "@/lib/auth";
import { agencyAccess, loadAgencyStores } from "@/lib/agency/views";

export const metadata: Metadata = { title: "Concorrentes · Agência" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store } = await searchParams;
  const data = await loadAgencyStores(user, typeof store === "string" ? store : null);
  return <CompetitorsClient key={data.store?.id ?? "todas"} {...data} access={agencyAccess(user)} />;
}
