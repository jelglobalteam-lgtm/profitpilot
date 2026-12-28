/** Resumo das leituras das caixas de email, para o Atendimento (sem acesso à base de dados: testável). */

export type MailboxReadView = { address: string; storeName: string; readAt: string };

export type MailboxReadSummary = {
  /** Leitura mais recente de todas as caixas (ISO) ou null se nunca houve registo. */
  latest: string | null;
  /** Caixas da mais antiga para a mais recente: a mais atrasada aparece primeiro. */
  boxes: MailboxReadView[];
  /** Passou a hora marcada da RivaSylt, a que lê mais vezes, e nenhuma caixa foi lida desde então. */
  late: boolean;
};

export function lastReadSummary(rows: MailboxReadView[], isLate: (latest: Date) => boolean): MailboxReadSummary {
  const boxes = [...rows].sort((a, b) => a.readAt.localeCompare(b.readAt));
  const latest = boxes.at(-1)?.readAt ?? null;
  return { latest, boxes, late: latest !== null && isLate(new Date(latest)) };
}

/** "há 12 min", "há 3 h", "há 2 dias". */
export function agoLabel(iso: string, now = Date.now()): string {
  const mins = Math.max(0, Math.round((now - new Date(iso).getTime()) / 60_000));
  if (mins < 1) return "agora mesmo";
  if (mins < 60) return `há ${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return `há ${d} ${d === 1 ? "dia" : "dias"}`;
}
