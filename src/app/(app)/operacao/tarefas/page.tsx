import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { TarefasClient } from "./tarefas-client";
import { getCurrentUser } from "@/lib/auth";
import { roleRank } from "@/lib/rbac";
import { buildOperationTaskBoard } from "@/lib/operation-tasks";

export const metadata: Metadata = { title: "Tarefas · Operação" };

export default async function TarefasPage({
  searchParams,
}: {
  searchParams: Promise<{
    filter?: string;
    taskStore?: string;
    store?: string;
    assignee?: string;
    /** Abre esta tarefa logo (link enviado nos lembretes do WhatsApp). */
    tarefa?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");

  const params = await searchParams;
  // O quadro carrega tudo; os filtros são aplicados no navegador (instantâneos).
  const scope = params.filter === "workspace" ? "workspace" : params.filter === "store" ? "store" : "all";
  const taskStore = params.taskStore ?? params.store ?? "";
  const initialStore = scope === "workspace" ? "workspace" : scope === "store" ? taskStore : "";
  const initialMine = params.assignee === "mine";
  const initialUnassigned = params.assignee === "unassigned";

  const board = await buildOperationTaskBoard(user, { scope: "all", assignee: "all" });
  const canEdit = roleRank(user.role) >= roleRank("editor");

  return (
    <TarefasClient
      board={board}
      canEdit={canEdit}
      initialStore={initialStore}
      initialMine={initialMine}
      initialUnassigned={initialUnassigned}
      initialTaskId={params.tarefa ?? ""}
    />
  );
}
