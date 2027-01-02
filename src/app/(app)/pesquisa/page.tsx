import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { PesquisaClient } from "./pesquisa-client";
import { loadRadar } from "@/lib/radar/suggestions";
import { getCurrentUser } from "@/lib/auth";
import { roleRank } from "@/lib/rbac";
import { listResearchItems } from "@/lib/research";
import { listCompetitorStores } from "@/lib/competitor-stores";
import { listResearchKeywords } from "@/lib/research-keywords";
import type { ResearchKind, ResearchStatus } from "@/lib/research-types";

export const metadata: Metadata = {
  title: "Pesquisa PR · ProfitPilot",
};

/** 300 s: «Importar a coleção» continua a criar os rascunhos no servidor depois da resposta (after()). */
export const maxDuration = 300;

export default async function PesquisaPage({
  searchParams,
}: {
  searchParams: Promise<{
    q?: string;
    kind?: string;
    status?: string;
    tab?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const sp = await searchParams;
  const kind =
    sp.kind === "product" || sp.kind === "collection"
      ? (sp.kind as ResearchKind)
      : "all";
  const status = (
    ["new", "shortlist", "testing", "winner", "rejected"] as ResearchStatus[]
  ).includes(sp.status as ResearchStatus)
    ? (sp.status as ResearchStatus)
    : "all";

  const [rows, keywords, stores, radar] = await Promise.all([
    listResearchItems(user, {}),
    listResearchKeywords(user),
    listCompetitorStores(user),
    loadRadar(user),
  ]);
  const canEdit = roleRank(user.role) >= roleRank("editor");

  return (
    <PesquisaClient
      rows={rows}
      keywords={keywords}
      stores={stores}
      radar={radar}
      canEdit={canEdit}
      initialQ={sp.q ?? ""}
      initialKind={kind}
      initialStatus={status}
      initialTab={sp.tab === "radar" ? "radar" : "items"}
    />
  );
}
