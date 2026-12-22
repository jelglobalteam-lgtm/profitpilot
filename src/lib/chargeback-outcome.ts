/** Resultado de uma disputa da Shopify Payments, em três grupos simples (sem acesso à base de dados: testável). */

export type DisputeOutcome = "ganha" | "perdida" | "em_curso";

/**
 * won = ganha. lost, accepted (aceite pela loja) e charge_refunded (cobrança devolvida) = dinheiro perdido.
 * O resto (needs_response, under_review, warning_*, vazio) = ainda em curso.
 */
export function disputeOutcome(status?: string | null): DisputeOutcome {
  const s = (status ?? "").toLowerCase().replace(/-/g, "_");
  if (s === "won") return "ganha";
  if (s === "lost" || s === "accepted" || s === "charge_refunded") return "perdida";
  return "em_curso";
}

export type OutcomeTotals = Record<DisputeOutcome, { count: number; amount: number }>;

export function outcomeTotals(rows: { status?: string | null; amount: number }[]): OutcomeTotals {
  const t: OutcomeTotals = {
    ganha: { count: 0, amount: 0 },
    perdida: { count: 0, amount: 0 },
    em_curso: { count: 0, amount: 0 },
  };
  for (const r of rows) {
    const g = t[disputeOutcome(r.status)];
    g.count += 1;
    g.amount += r.amount;
  }
  return t;
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** Frase-resumo: «1 disputa no período: ganha.» / «3 disputas no período: 1 ganha, 1 perdida, 1 em curso.» */
export function outcomeSentence(t: OutcomeTotals): string {
  const total = t.ganha.count + t.perdida.count + t.em_curso.count;
  if (total === 0) return "Nenhuma disputa no período.";
  const parts: string[] = [];
  if (t.ganha.count) parts.push(total === 1 ? "ganha" : plural(t.ganha.count, "ganha", "ganhas"));
  if (t.perdida.count) parts.push(total === 1 ? "perdida" : plural(t.perdida.count, "perdida", "perdidas"));
  if (t.em_curso.count) parts.push(total === 1 ? "em curso" : `${t.em_curso.count} em curso`);
  return `${plural(total, "disputa", "disputas")} no período: ${parts.join(", ")}.`;
}
