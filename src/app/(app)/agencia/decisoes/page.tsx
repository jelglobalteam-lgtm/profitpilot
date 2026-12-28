import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { DecisionsClient } from "@/app/(app)/agencia/decisoes/decisions-client";
import { getCurrentUser } from "@/lib/auth";
import { agencyAccess, loadDecisions } from "@/lib/agency/views";

export const metadata: Metadata = { title: "Decisões · Agência" };
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store } = await searchParams;
  const data = await loadDecisions(user, typeof store === "string" ? store : null);
  return <DecisionsClient key={data.store?.id ?? "todas"} {...data} access={agencyAccess(user)} />;
}
