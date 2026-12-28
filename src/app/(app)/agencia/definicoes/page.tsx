import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { SettingsClient } from "@/app/(app)/agencia/definicoes/settings-client";
import { getCurrentUser } from "@/lib/auth";
import { agencyAccess, loadAgencyStores } from "@/lib/agency/views";

export const metadata: Metadata = { title: "Definições da loja · Agência" };
export const dynamic = "force-dynamic";
// Mudar o estado da loja altera as campanhas uma a uma.
export const maxDuration = 300;

export default async function Page({ searchParams }: { searchParams: Promise<{ store?: string | string[] }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store } = await searchParams;
  const data = await loadAgencyStores(user, typeof store === "string" ? store : null);
  return <SettingsClient key={data.store?.id ?? "todas"} {...data} access={agencyAccess(user)} />;
}
