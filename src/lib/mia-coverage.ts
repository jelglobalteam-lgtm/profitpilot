/**
 * until: última mensagem da conversa guardada, nossa ou da Mia; miaUntil: última mensagem escrita pela Mia;
 * interpretedUntil: até onde a rotina da RivaSylt já leu e interpretou.
 */
export type MiaCoverageData = { until: string | null; importedAt: string | null; miaUntil: string | null; interpretedUntil: string | null };

/**
 * A Mia escreveu e nenhuma rotina leu ainda: a mensagem para ela pode lembrar coisas já respondidas.
 * Só contam as mensagens dela: as nossas não têm resposta por ler (22/12/2026).
 */
export function miaUninterpreted(c: Pick<MiaCoverageData, "miaUntil" | "interpretedUntil">): boolean {
  if (!c.miaUntil) return false;
  if (!c.interpretedUntil) return true;
  return new Date(c.miaUntil).getTime() > new Date(c.interpretedUntil).getTime();
}
