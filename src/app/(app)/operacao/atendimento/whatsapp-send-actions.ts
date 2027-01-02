"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { approveJoint, decideOutbox } from "@/lib/whatsapp-outbox";
import type { MiaConfirmation } from "@/lib/cost-guard-core";
import { loadMiaPanel } from "@/lib/mia-panel-data";
import { planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";
import { releaseProof, restoreAsked } from "@/lib/mia-asked-save";
import { buildJoint, jointItems } from "@/lib/mia-joint-message";
import { authorizeMiaCost, viewMiaCost, type CostView } from "@/lib/mia-cost";

type Result = { ok?: boolean; error?: string; status?: string };

/** Só o proprietário (o Emanuel) aprova o que sai pelo WhatsApp. */
async function owner() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner") return { user: null as never, error: "Só o proprietário aprova mensagens pelo WhatsApp." };
  return { user, error: null };
}

/** Aprova a mensagem única para a Mia e põe-na na fila: a ponte envia-a na leitura seguinte (até 15 min). */
export async function approveJointAction(input: { keys: string[]; text: string; textPt: string; confirm?: MiaConfirmation }): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  // Mesmo quando recusa: a página tem de passar a mostrar o que está agora na fila.
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  // A página pode estar aberta há horas: só se aprova se o texto visto ainda for o atual (nada já enviado, mudado ou na fila).
  const { messages, whatsapp, asked } = await loadMiaPanel({ workspaceId: String(user.workspaceId), role: user.role });
  const held = new Set(asked.held.map((h) => h.key));
  const items = jointItems(planMiaBatch(messages, Date.now(), queuedMiaIds(whatsapp.outbox)), whatsapp.outbox).filter((i) => !held.has(i.key));
  const current = buildJoint(items, new Set((input.keys ?? []).map(String)));
  if (!current.text || current.text !== input.text || current.textPt !== input.textPt)
    return { error: "Os pedidos mudaram desde que abriu a página, e nada foi enviado. Veja o texto atualizado antes de aprovar; se não mudar, atualize a página." };
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  // Só uma mensagem da fila escolhida: aprova-se essa, sem criar outra igual.
  if (current.keys.length === 1 && current.outboxIds.length === 1) return decideOutbox(wid, current.outboxIds[0], user.id, true, input.confirm);
  return approveJoint(wid, user.id, current, input.confirm);
}

/** Aprova ou cancela uma mensagem pedida pelo Chefe. */
export async function decideOutboxAction(input: { id: string; approve: boolean; confirm?: MiaConfirmation }): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  const r = await decideOutbox(new mongoose.Types.ObjectId(user.workspaceId), String(input.id ?? ""), user.id, Boolean(input.approve), input.confirm);
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return r;
}

/** O custo de um pedido retido e se o cliente já o pagou. Só lê. */
export async function viewMiaCostAction(id: string): Promise<CostView | { error: string }> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (!mongoose.isValidObjectId(id)) return { error: "Pedido inválido." };
  return viewMiaCost(new mongoose.Types.ObjectId(user.workspaceId), user, String(id));
}

/** Autoriza o custo de um novo envio que o cliente já pagou. Não é só do proprietário: quem confere é o servidor (mia-cost.ts). */
export async function authorizeMiaCostAction(input: { id: string; text: string; textPt: string; amount: string }): Promise<Result> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (!mongoose.isValidObjectId(input?.id)) return { error: "Pedido inválido." };
  const r = await authorizeMiaCost(new mongoose.Types.ObjectId(user.workspaceId), user, {
    id: String(input.id), text: String(input.text ?? ""), textPt: String(input.textPt ?? ""), amount: String(input.amount ?? ""),
  });
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return r;
}

/** Repõe na lista um pedido retirado por já ter sido perguntado no grupo. */
export async function restoreAskedAction(key: string): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  const r = await restoreAsked(new mongoose.Types.ObjectId(user.workspaceId), String(key ?? ""), user.name || "emanuel");
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return r;
}

/** Deixa passar um pedido segurado pelo travão (tabela, troca ou transportador), com o motivo à vista. */
export async function releaseProofAction(key: string, reason: string): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  const r = await releaseProof(new mongoose.Types.ObjectId(user.workspaceId), String(key ?? ""), String(reason ?? ""), user.name || "emanuel");
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return r;
}
