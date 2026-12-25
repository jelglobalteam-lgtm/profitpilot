/**
 * Aviso no grupo da equipa quando há mensagens novas à Mia por aprovar (pedido do Emanuel, 25/12/2026): um por leitura, com quantas
 * são e a ligação, sem identificar ninguém. A mesma mensagem não se avisa duas vezes. Sem base de dados, para se testar.
 */
export type ToApprove = {
  /** "m:<id>" para um pedido das rotinas, "f:<id>" para uma mensagem da fila. */
  key: string;
  reminder: boolean;
  /** Último envio, nos lembretes: cada novo lembrete é outra mensagem por aprovar. */
  sentAt: Date | null;
  /** Pedidos das rotinas que uma mensagem da fila leva. */
  carries: string[];
};

const lisbonHour = new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", hourCycle: "h23" });
/** Das 23:00 às 8:00 de Lisboa não sai: o que chegar junta-se no aviso da primeira leitura da manhã. */
export function noticeHours(now: Date): boolean {
  const h = Number(lisbonHour.format(now));
  return h >= 8 && h < 23;
}

const noticeKey = (i: ToApprove) => (i.reminder ? `${i.key}|${i.sentAt?.toISOString() ?? ""}` : i.key);

/** O aviso a enviar e as chaves que ficam avisadas, ou null se não há nada de novo. */
export function approvalNotice(items: ToApprove[], told: ReadonlySet<string>, link: string): { text: string; keys: string[] } | null {
  // Pedidos já avisados que passaram para uma só mensagem da fila não são novidade.
  const isNew = (i: ToApprove) => !told.has(noticeKey(i)) && !(i.carries.length && i.carries.every((id) => told.has(`m:${id}`)));
  if (!items.some(isNew)) return null;
  const n = items.length;
  return {
    text: `Há ${n} ${n === 1 ? "mensagem" : "mensagens"} para a Mia à espera de aprovação: ${link}`,
    keys: [...new Set(items.flatMap((i) => [noticeKey(i), ...i.carries.map((id) => `m:${id}`)]))],
  };
}
