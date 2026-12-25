/**
 * Quando lançar a tarefa do Claude que trata as mensagens da Mia (pedido do Emanuel, 25/12/2026): ao ritmo da leitura do grupo,
 * uma vez por leitura e só se ela escreveu. Uma mensagem está tratada quando a tarefa grava a comparação dela com as regras
 * (whatsapp_mia_rules_save). Sem base de dados, para se poder testar.
 */
import type { LaunchEvent } from "@/lib/automation-launch-core";
import type { MiaMessage } from "@/lib/mia-rules-core";

const MIN = 60_000;
/** Enquanto a tarefa anterior ainda tem mensagens por gravar, não se lança outra por cima. Ao fim disto conta como falhada. */
export const MIA_RUN_MS = 20 * MIN;
/** A leitura entrega as mensagens aos poucos e as imagens no fim: espera-se por ela, mas não por uma que ficou ligada a conversar. */
export const MIA_SETTLE_MS = 5 * MIN;
/** Arranques repetidos pelas mesmas mensagens, se a execução acabar sem as gravar. Depois disso ficam para a leitura dos emails. */
export const MIA_MAX_RETRIES = 1;

export type MiaLaunchState = {
  /** Fim da última leitura completa do grupo. */
  lastReadAt: Date | null;
  /** Última mensagem que já teve arranque, e quando foi esse arranque. */
  lastSlot: Date | null;
  lastLaunchAt: Date | null;
  /** Quantas vezes já se repetiu o arranque dessa mensagem. */
  retries: number;
};

const seen = (m: MiaMessage) => (m.seenAt ?? m.at).getTime();

/** Uma reação, uma chamada ou um autocolante não acorda ninguém: fica para quem vier a seguir. */
export const miaToHandle = (pending: MiaMessage[]) => pending.filter((m) => m.kind !== "outro" || m.text.trim());

/** O arranque a fazer agora, ou null. */
export function miaLaunchAt(pending: MiaMessage[], s: MiaLaunchState, now: Date): LaunchEvent | null {
  const times = miaToHandle(pending).map(seen);
  if (!times.length) return null;
  const newest = Math.max(...times);
  const running = s.lastLaunchAt && now.getTime() - s.lastLaunchAt.getTime() < MIA_RUN_MS;
  if (running && s.lastSlot && times.some((t) => t <= s.lastSlot!.getTime())) return null;
  const reading = !s.lastReadAt || newest > s.lastReadAt.getTime();
  if (reading && now.getTime() - newest < MIA_SETTLE_MS) return null;
  const again = Boolean(s.lastLaunchAt && s.lastSlot && newest <= s.lastSlot.getTime());
  if (again && s.retries >= MIA_MAX_RETRIES) return null;
  return { at: new Date(newest), again };
}
