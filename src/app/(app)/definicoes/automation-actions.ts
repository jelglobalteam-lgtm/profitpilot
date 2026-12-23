"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { routineOf } from "@/lib/automations-core";
import { automationsBelongTo, pauseAutomations, resumeAutomations } from "@/lib/automation-pause";

export type AutomationResult = { error?: string; message?: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Para ou retoma tudo o que sai sozinho, ou só uma rotina. Só o proprietário. */
export async function setAutomationsPausedAction(paused: boolean, routine?: string): Promise<AutomationResult> {
  if (routine !== undefined && !routineOf(String(routine))?.stop) return { error: "Esta rotina não se para aqui." };
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner" || !(await automationsBelongTo(user.workspaceId))) {
    return { error: "Só o proprietário pode parar ou retomar os automatismos." };
  }
  try {
    if (paused) {
      await pauseAutomations(user.name, routine);
      revalidatePath("/", "layout");
      return {};
    }
    const { toApprove, dropped } = await resumeAutomations(user.workspaceId, user.name, routine);
    revalidatePath("/", "layout");
    const notes = [
      toApprove && `${plural(toApprove, "mensagem para a Mia voltou", "mensagens para a Mia voltaram")} a pedir o seu sim, em Operação, WhatsApp.`,
      dropped && `${plural(dropped, "mensagem antiga para o grupo da equipa foi cancelada", "mensagens antigas para o grupo da equipa foram canceladas")}.`,
    ].filter(Boolean);
    return { message: [routine ? "Retomada." : "Tudo retomado. O que parou uma a uma continua parado.", ...notes].join(" ") };
  } catch {
    return { error: paused ? "Não foi possível parar. Tente outra vez." : `Não foi possível retomar: continua ${routine ? "parada" : "tudo parado"}. Tente outra vez.` };
  }
}
