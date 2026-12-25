/**
 * Quando lançar a tarefa do Claude que trata as mensagens da Mia (pedido do Emanuel, 25/12/2026): ao ritmo da leitura do grupo,
 * uma vez por leitura e só se ela escreveu. Uma mensagem está tratada quando a tarefa grava a comparação dela com as regras
 * (whatsapp_mia_rules_save), a última coisa que faz por ela. Sem base de dados, para se poder testar.
 */
import type { LaunchEvent } from "@/lib/automation-launch-core";

const MIN = 60_000;
/** Enquanto a tarefa anterior ainda tem mensagens por gravar, não se lança outra por cima. Ao fim disto conta como falhada. */
export const MIA_RUN_MS = 20 * MIN;
/** A leitura entrega as mensagens aos poucos e as imagens no fim: espera-se por ela, mas não por uma que ficou ligada a conversar. */
export const MIA_SETTLE_MS = 5 * MIN;
/** Arranques repetidos pelas mesmas mensagens, se a execução acabar sem as gravar. Depois disso ficam para a tarefa dos emails da RivaSylt. */
export const MIA_MAX_RETRIES = 1;
/** Depois disto já não se repete, pela mesma razão. Uma paragem pelo meio não conta. */
export const MIA_RETRY_WINDOW_MS = 120 * MIN;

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

/** Uma reação, uma chamada ou um autocolante não acorda ninguém: fica para quem vier a seguir. */
export const miaToHandle = <T extends MiaPending>(messages: T[]): T[] => messages.filter((m) => !["outro", "autocolante"].includes(m.kind) || m.text.trim());

/** O arranque a fazer agora, ou null. */
export function miaLaunchAt(pending: MiaPending[], s: MiaLaunchState, now: Date): LaunchEvent | null {
  const times = miaToHandle(pending).map((m) => m.seenAt.getTime());
  if (!times.length) return null;
  const newest = Math.max(...times);
  const t = now.getTime();
  const started = s.startedAt?.getTime();
  const slot = s.lastSlot?.getTime();
  if (started !== undefined && slot !== undefined && t - started < MIA_RUN_MS && times.some((x) => x <= slot)) return null;
  const reading = !s.lastReadAt || newest > s.lastReadAt.getTime();
  if (reading && t - newest < MIA_SETTLE_MS) return null;
  const again = started !== undefined && slot !== undefined && newest <= slot;
  if (again && (s.retries >= MIA_MAX_RETRIES || t - Math.max(started, s.resumedAt?.getTime() ?? 0) > MIA_RETRY_WINDOW_MS)) return null;
  return { at: new Date(newest), again };
}
