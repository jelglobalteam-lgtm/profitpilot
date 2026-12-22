"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { decideOutbox, requestOutbox } from "@/lib/whatsapp-outbox";
import { loadMiaPanel } from "@/lib/mia-panel-data";
import { buildMiaBatch, planMiaBatch, queuedMiaIds } from "@/lib/cs-mia-batch";

type Result = { ok?: boolean; error?: string; status?: string };

/** Só o proprietário (o Emanuel) aprova o que sai pelo WhatsApp. */
async function owner() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner") return { user: null as never, error: "Só o proprietário aprova mensagens pelo WhatsApp." };
  return { user, error: null };
}

/** Aprova a mensagem junta para a Mia e põe-na na fila: a ponte envia-a na leitura seguinte (até 15 min). */
export async function approveMiaBatchWhatsAppAction(input: { ids: string[]; text: string; textPt: string }): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  // Mesmo quando recusa: a página tem de passar a mostrar o que está agora na fila.
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  // A página pode estar aberta há horas: só se aprova se o texto visto ainda for o atual (nada já enviado, mudado ou na fila).
  const { messages, whatsapp } = await loadMiaPanel({ workspaceId: String(user.workspaceId), role: user.role });
  const current = buildMiaBatch(planMiaBatch(messages, Date.now(), queuedMiaIds(whatsapp.outbox)), new Set((input.ids ?? []).map(String)));
  if (!current.text || current.text !== input.text || (current.textPt || current.text) !== input.textPt)
    return { error: "Os pedidos mudaram desde que abriu a página, e nada foi enviado. Veja o texto atualizado antes de aprovar; se não mudar, atualize a página." };
  const r = await requestOutbox({
    workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
    text: current.text,
    textPt: current.textPt || current.text,
    requestedBy: "emanuel",
    reason: "Mensagem junta do separador Mia",
    miaMessageIds: current.ids,
    approvedByUser: user.id,
  });
  if (!r.ok) return { error: r.error };
  return { ok: true, status: r.status };
}

/** Aprova ou cancela uma mensagem pedida pelo Chefe. */
export async function decideOutboxAction(input: { id: string; approve: boolean }): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  const r = await decideOutbox(new mongoose.Types.ObjectId(user.workspaceId), String(input.id ?? ""), user.id, Boolean(input.approve));
  revalidatePath("/operacao/whatsapp");
  revalidatePath("/operacao/atendimento");
  return r;
}
