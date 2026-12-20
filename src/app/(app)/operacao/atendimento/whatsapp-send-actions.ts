"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { getCurrentUser } from "@/lib/auth";
import { decideOutbox, requestOutbox } from "@/lib/whatsapp-outbox";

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
  const r = await requestOutbox({
    workspaceId: new mongoose.Types.ObjectId(user.workspaceId),
    text: input.text,
    textPt: input.textPt,
    requestedBy: "emanuel",
    reason: "Mensagem junta do separador Mia",
    miaMessageIds: (input.ids ?? []).map(String),
    approvedByUser: user.id,
  });
  if (!r.ok) return { error: r.error };
  revalidatePath("/operacao/atendimento");
  return { ok: true, status: r.status };
}

/** Aprova ou cancela uma mensagem pedida pelo Chefe. */
export async function decideOutboxAction(input: { id: string; approve: boolean }): Promise<Result> {
  const { user, error } = await owner();
  if (error) return { error };
  const r = await decideOutbox(new mongoose.Types.ObjectId(user.workspaceId), String(input.id ?? ""), user.id, Boolean(input.approve));
  revalidatePath("/operacao/atendimento");
  return r;
}
