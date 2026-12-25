/**
 * Quando lançar a tarefa do Claude que trata as mensagens da Mia (pedido do Emanuel, 25/12/2026): a cada leitura do grupo vê-se se
 * ela escreveu, e lança-se uma vez por conversa, quando ela faz uma pausa, para não pagar um arranque por cada mensagem. O que ela
 * escreve de noite trata-se de uma só vez às 7:00 (Emanuel, 25/12/2026). Uma mensagem está tratada quando a tarefa grava a comparação dela com as regras
 * (whatsapp_mia_rules_save), a última coisa que faz por ela. Sem base de dados, para se poder testar.
 */
import type { LaunchEvent } from "@/lib/automation-launch-core";
import { previousRun, type Schedule } from "@/lib/automations-core";

const MIN = 60_000;
/** Enquanto a tarefa anterior ainda tem mensagens por gravar, não se lança outra por cima. Ao fim disto conta como falhada. */
export const MIA_RUN_MS = 20 * MIN;
/** A leitura entrega as mensagens aos poucos e as imagens no fim: espera-se por ela, mas não por uma que ficou ligada a conversar. */
export const MIA_SETTLE_MS = 5 * MIN;
/** Pausa da Mia que fecha a conversa: cerca de três leituras, com folga para o atraso de cada uma. */
export const MIA_QUIET_MS = 40 * MIN;
/** Se ela não parar de escrever, a primeira mensagem não espera mais do que isto. */
export const MIA_MAX_WAIT_MS = 90 * MIN;
/** Arranques repetidos pelas mesmas mensagens, se a execução acabar sem as gravar. Depois disso ficam para a tarefa dos emails da RivaSylt. */
export const MIA_MAX_RETRIES = 1;
/** Uma mensagem por gravar há mais do que isto (a espera pela pausa e mais uma hora) já não repete arranques nem segura os das novas. Uma paragem pelo meio não conta. */
export const MIA_RETRY_WINDOW_MS = MIA_MAX_WAIT_MS + 60 * MIN;

export type MiaPending = { seenAt: Date; kind: string; text: string };
export type MiaLaunchState = {
  /** Fim da última leitura completa do grupo. */
  lastReadAt: Date | null;
  /** Última mensagem que já teve arranque. */
  lastSlot: Date | null;
  /** Quando foi esse arranque. null = foi recusado, ou não houve nenhum: não há nada a correr nem a repetir. */
  startedAt: Date | null;
  /** Quantas vezes já se repetiu. */
  retries: number;
  resumedAt: Date | null;
};

const lisbon = (time: string): Schedule => ({ kind: "horas", times: [time], tz: "Europe/Lisbon" });
const NIGHT_FROM = lisbon("23:00");
const NIGHT_TO = lisbon("07:00");

/** Das 23:00 às 7:00 de Lisboa nada de novo chama a tarefa. */
export const miaNight = (now: Date): boolean => previousRun(NIGHT_FROM, now)! > previousRun(NIGHT_TO, now)!;

/** Desde quando se podia tratar uma mensagem: as que ficaram para a manhã contam a partir das 7:00, ou de agora se ainda é noite. */
export function miaReadyAt(seenAt: Date, now: Date): Date {
  const morning = miaNight(now) ? now : previousRun(NIGHT_TO, now)!;
  const evening = previousRun(NIGHT_FROM, morning)!.getTime() - MIA_MAX_WAIT_MS;
  return seenAt < morning && seenAt.getTime() >= evening ? morning : seenAt;
}

/** Uma reação, uma chamada ou um autocolante não acorda ninguém: fica para quem vier a seguir. */
export const miaToHandle = <T extends MiaPending>(messages: T[]): T[] => messages.filter((m) => !["outro", "autocolante"].includes(m.kind) || m.text.trim());

/** O arranque a fazer agora, ou null. */
export function miaLaunchAt(pending: MiaPending[], s: MiaLaunchState, now: Date): LaunchEvent | null {
  const times = miaToHandle(pending).map((m) => m.seenAt.getTime());
  if (!times.length) return null;
  const newest = Math.max(...times);
  const t = now.getTime();
  const slot = s.lastSlot?.getTime();
  const resumed = s.resumedAt?.getTime() ?? 0;
  const recent = times.filter((x) => t - Math.max(miaReadyAt(new Date(x), now).getTime(), resumed) < MIA_RETRY_WINDOW_MS);
  // Uma repetição leva também as novas, que chegaram antes dela.
  if (isRunning(s, now) && recent.some((x) => slot !== undefined && (x <= slot || (s.retries > 0 && x <= s.startedAt!.getTime())))) return null;
  const reading = !s.lastReadAt || newest > s.lastReadAt.getTime();
  if (reading && t - newest < MIA_SETTLE_MS) return null;
  // As que já tiveram arranque não voltam a esperar.
  const fresh = times.filter((x) => s.startedAt === null || slot === undefined || x > slot);
  if (fresh.length && (miaNight(now) || (t - newest < MIA_QUIET_MS && t - Math.min(...fresh) < MIA_MAX_WAIT_MS))) {
    // As que uma execução deixou por gravar repetem já, sem esperar pela pausa das novas nem pela manhã.
    const left = s.startedAt !== null && slot !== undefined && recent.some((x) => x <= slot);
    return left && s.retries < MIA_MAX_RETRIES ? { at: s.lastSlot!, again: true } : null;
  }
  const again = s.startedAt !== null && slot !== undefined && newest <= slot;
  // Quem parou a meio do tratamento tem direito a mais um arranque ao retomar.
  if (again && (!recent.length || (s.retries >= MIA_MAX_RETRIES && resumed <= s.startedAt!.getTime()))) return null;
  return { at: new Date(newest), again };
}

const isRunning = (s: MiaLaunchState, now: Date) => s.startedAt !== null && now.getTime() - s.startedAt.getTime() < MIA_RUN_MS;

/**
 * Mensagens nossas à Mia seguradas há mais de 1 h, à espera de ser comparadas com o que se escreveu depois. Só chamam a tarefa se não
 * houver mensagens dela a tratar, que têm prioridade, nunca de noite, e uma vez por cada uma: `dueAt` é a hora a que se fez 1 h.
 */
export function heldLaunchAt(dueAt: Date[], pending: MiaPending[], s: MiaLaunchState, now: Date): LaunchEvent | null {
  const due = dueAt.filter((d) => d <= now);
  if (!due.length || miaNight(now) || isRunning(s, now) || miaToHandle(pending).some((m) => now.getTime() - miaReadyAt(m.seenAt, now).getTime() < MIA_RETRY_WINDOW_MS)) return null;
  return { at: new Date(Math.max(...due.map((d) => d.getTime()))), again: false, held: true };
}
