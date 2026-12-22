"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { automationsBelongTo, pauseAutomations, resumeAutomations } from "@/lib/automation-pause";

export type AutomationResult = { error?: string; message?: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Para ou retoma tudo o que sai sozinho. Só o proprietário. */
export async function setAutomationsPausedAction(paused: boolean): Promise<AutomationResult> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner" || !(await automationsBelongTo(user.workspaceId))) {
    return { error: "Só o proprietário pode parar ou retomar os automatismos." };
  }
  try {
    if (paused) {
      await pauseAutomations(user.name);
      revalidatePath("/", "layout");
      return {};
    }
    const { toApprove, dropped } = await resumeAutomations(user.workspaceId, user.name);
    revalidatePath("/", "layout");
    const notes = [
      toApprove && `${plural(toApprove, "mensagem para a Mia voltou", "mensagens para a Mia voltaram")} a pedir o seu sim, em Operação, WhatsApp.`,
      dropped && `${plural(dropped, "mensagem antiga para o grupo da equipa foi cancelada", "mensagens antigas para o grupo da equipa foram canceladas")}.`,
    ].filter(Boolean);
    return { message: ["Tudo retomado.", ...notes].join(" ") };
  } catch {
    return { error: paused ? "Não foi possível parar. Tente outra vez." : "Não foi possível retomar: continua tudo parado. Tente outra vez." };
  }
}
