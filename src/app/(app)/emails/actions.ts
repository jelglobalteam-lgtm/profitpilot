"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { ActionResult } from "@/app/(app)/agencia/actions";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import { LIMITS } from "@/lib/email/approval-core";
import { approveEmail, closeEmail, prepareEmail } from "@/lib/email/approvals";
import { refreshEmailStats } from "@/lib/email/stats";
import { roleRank } from "@/lib/rbac";

const id = z.string().regex(/^[a-f0-9]{24}$/i, "Pedido inválido.");
const long = (what: string) => z.string().trim().min(1, `Falta ${what}.`).max(LIMITS.text, `Texto demasiado comprido: no máximo ${LIMITS.text} caracteres.`);
const textSchema = z.object({
  subject: z.string().trim().min(1, "Falta o assunto.").max(LIMITS.subject, `O assunto tem no máximo ${LIMITS.subject} caracteres.`),
  text: long("o texto do email"),
  textPt: long("a tradução"),
});

async function act(role: "editor" | "owner", run: (user: CurrentUser, by: string) => Promise<string | { warn: string }>): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    if (role === "owner" ? user.role !== "owner" : roleRank(user.role) < roleRank("editor")) throw new Error(role === "owner" ? "Só o proprietário pode decidir." : "Sem permissão.");
    const r = await run(user, user.name || user.username || "Utilizador");
    return typeof r === "string" ? { ok: true, message: r } : { ok: true, message: r.warn, warn: true };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Dados inválidos." };
    return { ok: false, error: e instanceof Error ? e.message : "Erro inesperado." };
  } finally {
    // Também com erro: um envio pode ter ficado a meio.
    revalidatePath("/emails");
  }
}

const people = (n: number) => (n === 1 ? "1 pessoa" : `${n} pessoas`);

export async function refreshEmailsAction(storeId: string): Promise<ActionResult> {
  return act("editor", async (user) => {
    await refreshEmailStats(user, id.parse(storeId));
    return "Atualizado.";
  });
}

export async function prepareEmailAction(storeId: string, input: z.infer<typeof textSchema>): Promise<ActionResult> {
  return act("editor", async (user, by) => `Pronto para aprovar: ${people(await prepareEmail(user, by, id.parse(storeId), textSchema.parse(input)))}. Nada foi enviado.`);
}

export async function approveEmailAction(approvalId: string, preparedAt: string, shopifyReady: boolean): Promise<ActionResult> {
  return act("owner", async (user, by) => {
    if (shopifyReady !== true) throw new Error("Confirme primeiro que o fluxo da Shopify está ativo e com este texto.");
    const r = await approveEmail(user, by, id.parse(approvalId), z.iso.datetime("Pedido inválido.").parse(preparedAt));
    if (r.failed) return { warn: `Passado à Shopify para ${people(r.sent)}. Faltam ${people(r.failed)}: carregue em «Continuar».` };
    return `Passado à Shopify para ${people(r.sent)}.${r.dropped ? ` ${people(r.dropped)} de fora, por já não cumprirem as condições.` : ""}`;
  });
}

export async function closeEmailAction(approvalId: string): Promise<ActionResult> {
  return act("owner", async (user, by) => ((await closeEmail(user, by, id.parse(approvalId))) === "rejected" ? "Recusado. Nada foi enviado." : "Parado. Não sai para mais ninguém."));
}
