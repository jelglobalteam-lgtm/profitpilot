import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadDetails } from "@/lib/page-details/service";
import { DetailsClient } from "./details-client";

export const metadata: Metadata = { title: "Copiar pormenores · Montagem" };
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export default async function DetailsPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { id } = await params;
  const view = await loadDetails(user, id).catch((e) => (e instanceof Error ? e.message : "A coleção não abriu."));
  return (
    <div className="space-y-4">
      <Link href={`/operacao/montagem/${id}`} className="text-sm text-accent hover:underline">Voltar à Montagem</Link>
      {typeof view === "string" ? <p role="alert" className="rounded-lg border border-border bg-surface px-4 py-8 text-center text-sm">{view}</p> : <DetailsClient view={view} />}
    </div>
  );
}
