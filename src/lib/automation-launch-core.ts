/**
 * Arranque das tarefas do Claude pela app (pedido do Emanuel, 23/12/2026): uma tarefa parada não chega a arrancar,
 * por isso não gasta uso. Regras sem base de dados, para se poderem testar.
 *
 * O endereço /fire abre uma conversa nova por cada chamada e não reconhece repetições: cada hora marcada
 * reserva-se antes de chamar, e na dúvida não se repete.
 */
import { previousRun, type LaunchSource, type Routine, type Schedule } from "@/lib/automations-core";
import type { PauseState } from "@/lib/automation-pause-core";

const MIN = 60_000;

/** O endereço de arranque, como a página da tarefa no Claude o mostra. */
export const FIRE_URL = /^https:\/\/api\.anthropic\.com\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/;
const FIRE_TOKEN = /^sk-ant-\S{20,}$/;

/** Texto junto a cada arranque: a tarefa recebe-o como informação, não como ordem. */
export const LAUNCH_TEXT = "Execução à hora marcada, lançada pela app. Seguir o texto desta tarefa.";

/** Nas tarefas lançadas por haver trabalho. Nunca leva o que alguém escreveu, que se lê pela app como dado. */
export const EVENT_LAUNCH_TEXT: Record<LaunchSource, string> = {
  mia: "Há mensagens novas da Mia por tratar, lidas agora no grupo. Seguir o texto desta tarefa.",
};
/** Quando o que há são mensagens nossas à Mia seguradas, ou um recado de outra rotina. */
export const HELD_LAUNCH_TEXT = "Não há mensagens novas da Mia. Há mensagens nossas para ela seguradas há mais de 1 hora, por rever (whatsapp_mia_check_pending), ou um recado de outra rotina por tratar. Seguir o texto desta tarefa.";
/** at: hora a que chegou o trabalho mais recente. again: a execução anterior acabou sem o tratar. held: são mensagens nossas seguradas ou um recado. */
export type LaunchEvent = { at: Date; again: boolean; held?: boolean };

/** Uma reserva sem resultado ao fim disto ficou a meio: não se sabe se a tarefa arrancou. */
const STUCK_MS = 5 * MIN;
/** Sem a app ter tratado a hora marcada ao fim disto, avisa-se. */
const OVERDUE_MS = 35 * MIN;

/**
 * ok = a última hora ficou tratada; a_verificar = reservada, a ver se há trabalho, ainda nada foi chamado; a_lancar = reservada, ainda sem resposta; repetir = recusada, tenta outra vez;
 * falhou = recusada de vez; por_confirmar = sem resposta, pode ter arrancado; perdida = passou a hora.
 */
export const LAUNCH_STATES = ["ok", "a_verificar", "a_lancar", "repetir", "falhou", "por_confirmar", "perdida"] as const;
export type LaunchState = (typeof LAUNCH_STATES)[number];

export type LaunchRow = {
  enabled: boolean;
  /** Só contam as horas marcadas depois de se ligar. */
  enabledAt: Date | null;
  /** Última hora marcada de que a app já tratou. */
  lastSlot: Date | null;
  state: LaunchState;
  claimedAt: Date | null;
  nextTryAt: Date | null;
};

/** Horário quando é a app a lançar: sempre pela hora de Lisboa. */
export const launchSchedule = (r: Routine): Schedule => r.launchSchedule ?? r.schedule;

/** Até quando ainda vale a pena arrancar com atraso. */
export const launchWindowMs = (r: Routine): number => (r.schedule.kind === "hora_a_hora" ? 45 : 90) * MIN;

export type LaunchStep =
  | { do: "nada" }
  /** Reservar esta hora e lançar. unchecked: a verificação ficou a meio, por isso lança-se sem a repetir. */
  | { do: "lancar"; slot: Date; unchecked?: boolean }
  /** Parada: a hora passa sem arranque e não se recupera ao retomar. */
  | { do: "saltar"; slot: Date }
  | { do: "perdida"; slot: Date }
  | { do: "por_confirmar"; slot: Date };

const NOTHING: LaunchStep = { do: "nada" };

/** `event`: nas tarefas sem horário, o trabalho por tratar e se é para repetir o arranque dele (null = não há nada a lançar). */
export function launchStep(r: Routine, row: LaunchRow, paused: boolean, resumedAt: Date | null, now: Date, event: LaunchEvent | null = null): LaunchStep {
  if (!row.enabled || !row.enabledAt) return NOTHING;
  if (row.state === "a_lancar" && row.lastSlot && (!row.claimedAt || now.getTime() - row.claimedAt.getTime() > STUCK_MS)) {
    return { do: "por_confirmar", slot: row.lastSlot };
  }
  if (row.state === "a_verificar" && row.lastSlot) {
    if (row.claimedAt && now.getTime() - row.claimedAt.getTime() <= STUCK_MS) return NOTHING;
    // Nada foi chamado ainda: lança-se agora, sem arriscar outra verificação a meio.
    if (paused || (resumedAt && row.lastSlot <= resumedAt)) return { do: "saltar", slot: row.lastSlot };
    return now.getTime() - row.lastSlot.getTime() > launchWindowMs(r) ? { do: "perdida", slot: row.lastSlot } : { do: "lancar", slot: row.lastSlot, unchecked: true };
  }
  const slot = r.onEvent ? (event?.at ?? null) : previousRun(launchSchedule(r), now);
  if (!slot || slot <= row.enabledAt) return NOTHING;
  const again = event?.again || (row.state === "repetir" && row.lastSlot !== null && (r.onEvent ? slot <= row.lastSlot : row.lastSlot.getTime() === slot.getTime()));
  if (row.lastSlot && slot <= row.lastSlot && !again) return NOTHING;
  // Uma chamada ainda a decorrer acaba primeiro: a hora seguinte fica para a verificação a seguir.
  if (row.state === "a_lancar") return NOTHING;
  if (r.onEvent) {
    // O trabalho por fazer não perde a validade: parada espera, e ao retomar ainda se trata.
    return paused || (row.state === "repetir" && row.nextTryAt && row.nextTryAt > now) ? NOTHING : { do: "lancar", slot: row.lastSlot && row.lastSlot > slot ? row.lastSlot : slot };
  }
  if (paused || (resumedAt && slot <= resumedAt)) return { do: "saltar", slot };
  if (now.getTime() - slot.getTime() > launchWindowMs(r)) return { do: "perdida", slot };
  if (again && row.nextTryAt && row.nextTryAt > now) return NOTHING;
  return { do: "lancar", slot };
}

/** O «Parar tudo» trava todos os arranques, mesmo das tarefas que só leem. */
export function launchPause(all: PauseState, own: PauseState): { paused: boolean; resumedAt: Date | null } {
  const times = [all.resumedAt, own.resumedAt].filter((d): d is Date => d !== null).map((d) => d.getTime());
  return { paused: all.paused || own.paused, resumedAt: times.length ? new Date(Math.max(...times)) : null };
}

/** O que fazer com a resposta do Claude. status null = não houve resposta. */
export function fireOutcome(status: number | null, retryAfterS: number | null, now: Date): { state: LaunchState; error: string; nextTryAt: Date | null } {
  const end = (state: LaunchState, error: string) => ({ state, error, nextTryAt: null });
  if (status === null) return end("por_confirmar", "O Claude não respondeu: pode ter arrancado ou não. Não se repetiu, para não correr duas vezes.");
  if (status >= 200 && status < 300) return end("ok", "");
  if (status === 400) return end("falhou", "O Claude recusou: a tarefa está desligada lá. Tem de ficar ligada.");
  if (status === 401 || status === 403) return end("falhou", "O Claude recusou a chave: gerar outra na tarefa e guardá-la aqui.");
  if (status === 404) return end("falhou", "Esta tarefa já não existe no Claude.");
  // Só o que a documentação manda repetir. Noutro erro do servidor (502, 504) a tarefa pode ter arrancado.
  if (status >= 500 && ![500, 503].includes(status)) return end("por_confirmar", `O Claude deu erro (${status}): pode ter arrancado ou não. Não se repetiu, para não correr duas vezes.`);
  if (status === 429 || status >= 500) {
    const wait = Math.max(MIN, (retryAfterS && retryAfterS > 0 ? retryAfterS : 0) * 1000);
    return { state: "repetir", error: status === 429 ? "Limite de arranques por hora atingido. Volta a tentar sozinha." : `O Claude deu erro (${status}). Volta a tentar sozinha.`, nextTryAt: new Date(now.getTime() + wait) };
  }
  return end("falhou", `O Claude recusou o arranque (${status}).`);
}

/** Problema a mostrar agora, ou null. Uma rotina parada nunca é um problema. */
export function launchProblem(r: Routine, row: LaunchRow & { error: string }, paused: boolean, resumedAt: Date | null, now: Date): { slot: Date; text: string } | null {
  if (!row.enabled || !row.enabledAt || paused) return null;
  const slot = previousRun(launchSchedule(r), now);
  const untouched = slot && slot > row.enabledAt && !(resumedAt && slot <= resumedAt) && (!row.lastSlot || slot > row.lastSlot);
  if (untouched && now.getTime() - slot.getTime() > OVERDUE_MS) return { slot, text: "A app não a lançou à hora marcada." };
  if (row.lastSlot && ["falhou", "por_confirmar", "perdida", "repetir"].includes(row.state)) return { slot: row.lastSlot, text: row.error || "Não arrancou." };
  return null;
}

/** Confere o que se colou. Devolve o erro, ou os dois valores limpos. */
export function readLaunchKey(url: string, token: string): { error: string } | { url: string; token: string } {
  const u = url.trim();
  const t = token.trim().replace(/^Bearer\s+/i, "");
  if (!FIRE_URL.test(u)) return { error: "O endereço não é o de uma tarefa do Claude: começa por https://api.anthropic.com/ e acaba em /fire." };
  if (!FIRE_TOKEN.test(t)) return { error: "A chave não parece certa: começa por sk-ant- e copia-se inteira." };
  return { url: u, token: t };
}
