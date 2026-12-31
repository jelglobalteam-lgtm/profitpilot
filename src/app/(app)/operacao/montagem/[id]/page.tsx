import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { roleRank } from "@/lib/rbac";
import { getBuildView } from "@/lib/collection-build/views";
import { loadFlow } from "@/lib/collection-flow/view";
import { MontagemClient } from "./montagem-client";

export const metadata: Metadata = { title: "Montagem de coleção · Operação" };
export const dynamic = "force-dynamic";
/** Ler origens, procurar correspondências e aplicar na Shopify podem demorar. */
// 300 s: «Confirmar e importar» continua a importação no servidor depois da resposta (after()).
export const maxDuration = 300;

export default async function MontagemPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  const view = await getBuildView(user, id).catch(() => null);
  if (!view) notFound();
  const flow = await loadFlow(user, id);
  return <MontagemClient key={flow ? "fluxo" : "manual"} view={view} flow={flow} canEdit={roleRank(user.role) >= roleRank("editor")} />;
}
