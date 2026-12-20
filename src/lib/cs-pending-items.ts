/** Uma linha do quadro "Para decidir": quantas, o quê, o que fazer e onde. */
export type PendingItem = { key: string; count: number; label: string; hint: string; tab: string };

export type PendingInput = {
  /** Casos de clientes à espera de aprovação ou de escolha. */
  cases: number;
  /** Pedidos à Mia em rascunho (cs_mia_messages). */
  miaDraftIds: string[];
  /** Fila de envio do WhatsApp ainda não enviada nem cancelada. */
  outbox: { status: string; miaMessageIds: string[] }[];
  /** Contrapropostas de preço da Mia por aceitar ou recusar. */
  counterOffers: number;
  /** Mensagens dos avisos de faturas (só as que pedem dinheiro ao Emanuel chegam ao quadro). */
  invoiceMessages: string[];
};

const word = (n: number, one: string, many: string) => (n === 1 ? one : many);

/** Avisos de faturas que pedem um pagamento ao Emanuel; os outros são das rotinas (importar, conferir, perguntar). */
export function isPaymentIssue(message: string): boolean {
  return /^O saldo pré-pago de impostos da Mia está negativo/.test(message) || /\bvenceu há \d+ dia/.test(message);
}

/**
 * O quadro mostra só o que precisa de uma decisão do Emanuel.
 * Mensagens à Mia: as da fila do WhatsApp por aprovar e os rascunhos que ainda não estão nessa fila (sem contar duas vezes).
 */
export function pendingDecisions(i: PendingInput): PendingItem[] {
  const queued = new Set(i.outbox.flatMap((o) => o.miaMessageIds));
  const toApprove = i.outbox.filter((o) => o.status === "por_aprovar").length;
  const drafts = i.miaDraftIds.filter((id) => !queued.has(id)).length;
  const mia = toApprove + drafts;
  const payments = i.invoiceMessages.filter(isPaymentIssue).length;
  const out: PendingItem[] = [];
  if (i.cases > 0)
    out.push({
      key: "casos",
      count: i.cases,
      label: word(i.cases, "caso de cliente", "casos de clientes"),
      hint: "aprovar a resposta ou escolher a opção",
      tab: "casos",
    });
  if (mia > 0)
    out.push({
      key: "mia",
      count: mia,
      label: word(mia, "mensagem à Mia", "mensagens à Mia"),
      hint: "aprovar antes de seguir pelo WhatsApp",
      tab: "mia",
    });
  if (i.counterOffers > 0)
    out.push({
      key: "contrapropostas",
      count: i.counterOffers,
      label: word(i.counterOffers, "contraproposta de preço", "contrapropostas de preço"),
      hint: "aceitar ou recusar o preço da Mia",
      tab: "precos",
    });
  if (payments > 0)
    out.push({
      key: "pagamentos",
      count: payments,
      label: word(payments, "pagamento por fazer", "pagamentos por fazer"),
      hint: "fatura vencida ou saldo da Mia negativo",
      tab: "faturas",
    });
  return out;
}
