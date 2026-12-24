"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import { getCurrentUser } from "@/lib/auth";
import { saveLaunchKey, setLaunchEnabled } from "@/lib/automation-launch";
import { testWatch } from "@/lib/automation-watch";
import { automationsBelongTo, canStop, loadPause, pauseAutomations, resumeAutomations } from "@/lib/automation-pause";

export type AutomationResult = { error?: string; message?: string };

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Para ou retoma tudo o que sai sozinho, ou só uma rotina. Só o proprietário. */
export async function setAutomationsPausedAction(paused: boolean, routine?: string): Promise<AutomationResult> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner" || !(await automationsBelongTo(user.workspaceId))) {
    return { error: "Só o proprietário pode parar ou retomar os automatismos." };
  }
  if (routine !== undefined && !(await canStop(String(routine)))) return { error: "Esta rotina não se para aqui." };
  try {
    if (paused) {
      await pauseAutomations(user.name, routine);
      revalidatePath("/", "layout");
      return {};
    }
    const { toApprove, dropped } = await resumeAutomations(user.workspaceId, user.name, routine);
    revalidatePath("/", "layout");
    const notes = [
      toApprove && `${plural(toApprove, "mensagem voltou", "mensagens voltaram")} a pedir o seu sim, em Operação, WhatsApp.`,
      dropped && `${plural(dropped, "mensagem antiga para o grupo da equipa foi cancelada", "mensagens antigas para o grupo da equipa foram canceladas")}.`,
    ].filter(Boolean);
    return { message: [routine ? "Retomada." : "Tudo retomado. O que parou uma a uma continua parado.", ...notes].join(" ") };
  } catch {
    return { error: paused ? "Não foi possível parar. Tente outra vez." : `Não foi possível retomar: continua ${routine ? "parada" : "tudo parado"}. Tente outra vez.` };
  }
}

async function launchOwner(): Promise<string | null> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  return user.role === "owner" && (await automationsBelongTo(user.workspaceId)) ? user.name : null;
}

const NOT_OWNER = { error: "Só o proprietário pode mudar quem lança as tarefas." };

/** Guarda o endereço e a chave da tarefa do Claude de uma rotina. Não liga nada. */
export async function saveLaunchKeyAction(routine: string, url: string, token: string): Promise<AutomationResult> {
  const name = await launchOwner();
  if (name === null) return NOT_OWNER;
  let turnedOff = false;
  try {
    const r = await saveLaunchKey(String(routine), String(url), String(token), name);
    if ("error" in r) return r;
    turnedOff = r.turnedOff;
  } catch {
    return { error: "Não foi possível guardar. Tente outra vez." };
  }
  revalidatePath("/operacao/automacoes");
  return {
    message: turnedOff
      ? "Chave guardada. Como é outra tarefa, a app deixou de a lançar: falta tirar-lhe o horário no Claude e carregar em «Passar para a app»."
      : "Chave guardada.",
  };
}

/** Passa o arranque de uma tarefa para a app, ou devolve-o ao Claude. */
export async function setLaunchEnabledAction(routine: string, on: boolean): Promise<AutomationResult> {
  const name = await launchOwner();
  if (name === null) return NOT_OWNER;
  try {
    const error = await setLaunchEnabled(String(routine), on === true, name);
    if (error) return { error };
  } catch {
    return { error: "Não foi possível mudar. Atualize a página para ver o estado." };
  }
  revalidatePath("/", "layout");
  if (on && (await loadPause(String(routine)).catch(() => null))?.paused) return { message: "Passou para a app, mas está parada: só arranca depois de a retomar." };
  return { message: on ? "A app lança-a a partir da próxima hora marcada." : "A app deixou de a lançar. Ponha o horário outra vez na tarefa, no Claude, ou ela não volta a correr." };
}

/** Ensaio dos dois avisos do vigia: um no grupo da equipa e um por email ao proprietário. */
export async function testWatchAction(): Promise<AutomationResult> {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  if (user.role !== "owner" || !(await automationsBelongTo(user.workspaceId))) return { error: "Só o proprietário pode ensaiar os avisos." };
  if ((await loadPause("vigia")).paused) return { error: "O vigia está parado: retome-o antes de ensaiar." };
  const results = await testWatch(user.workspaceId);
  const bad = results.filter((r) => r.error);
  if (bad.length) return { error: bad.map((r) => `Não seguiu pelo ${r.via}: ${r.error}`).join(" ") };
  return { message: "Ensaio pedido. O email deve chegar já; no grupo da equipa aparece na próxima leitura do WhatsApp, até 15 minutos." };
}
