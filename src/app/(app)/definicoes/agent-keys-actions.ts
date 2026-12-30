"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { isScope } from "@/lib/agents/core";
import { createAgentKey, revokeAgentKey } from "@/lib/agents/keys";
import { getCurrentUser } from "@/lib/auth";
import { isWorkspaceOwner } from "@/lib/workspace-ownership";

async function owner() {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  return (await isWorkspaceOwner(user.id, user.workspaceId)) ? user : null;
}
const DENIED = "Só o proprietário gere as chaves dos agentes.";

export async function createAgentKeyAction(input: { name: string; scopes: string[] }): Promise<{ key?: string; error?: string }> {
  const user = await owner();
  if (!user) return { error: DENIED };
  const name = String(input.name ?? "").trim().slice(0, 60);
  const scopes = Array.isArray(input.scopes) ? [...new Set(input.scopes.filter(isScope))] : [];
  if (!name) return { error: "Escreva o nome do agente." };
  if (!scopes.length) return { error: "Escolha pelo menos um acesso." };
  const key = await createAgentKey(user.workspaceId, user.id, name, scopes);
  revalidatePath("/definicoes");
  return { key };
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
