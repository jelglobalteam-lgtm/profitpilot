"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isAssistant, isScope } from "@/lib/agents/core";
import { assignTask, createAgentKey, revokeAgentKey } from "@/lib/agents/keys";
import { getCurrentUser } from "@/lib/auth";
import { isWorkspaceOwner } from "@/lib/workspace-ownership";

async function owner() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (await isWorkspaceOwner(user.id, user.workspaceId)) ? user : null;
}
const DENIED = "Só o proprietário gere as chaves dos agentes.";

export async function createAgentKeyAction(assistant: string): Promise<{ key?: string; error?: string }> {
  const user = await owner();
  if (!user) return { error: DENIED };
  if (!isAssistant(assistant)) return { error: "Assistente desconhecido." };
  const key = await createAgentKey(user.workspaceId, user.id, assistant);
  revalidatePath("/definicoes");
  return { key };
}

export async function assignTaskAction(task: string, to: string): Promise<{ error?: string }> {
  const user = await owner();
  if (!user) return { error: DENIED };
  if (!isScope(task) || (to !== "" && !isAssistant(to))) return { error: "Escolha inválida." };
  try {
    await assignTask(user.workspaceId, task, to);
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro inesperado." };
  }
  revalidatePath("/definicoes");
  return {};
}

export async function revokeAgentKeyAction(id: string): Promise<{ error?: string }> {
  const user = await owner();
  if (!user) return { error: DENIED };
  try {
    await revokeAgentKey(user.workspaceId, String(id));
  } catch (e) {
    return { error: e instanceof Error ? e.message : "Erro inesperado." };
  }
  revalidatePath("/definicoes");
  return {};
}
