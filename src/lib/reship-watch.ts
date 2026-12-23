/**
 * Vigia dos descontos por reenvios (Emanuel, 23/12/2026 03:55: «monitorizar que não vamos ser descontados por causa
 * destes reenvios»). Só com o que a app já lê: partes da PrimeFlow e faturas da Mia. Funções puras.
 *
 * Limite: a PrimeFlow não dá os movimentos do saldo. Um desconto que não crie uma parte nem venha numa fatura não se vê aqui.
 */

export type WatchedPart = {
  number: string;
  store: string;
  shopifyNumber: string;
  status: string;
  paid: boolean;
  quote: number;
  refunded: number;
  item: string;
  created: string;
  paidOn: string;
  shippedOn: string;
};

/** number: a parte (1234-A-2); amount: o preço dela; paid: já saiu do saldo. */
export type Reship = { store: string; order: string; number: string; amount: number; paid: boolean; at: string };

const GONE = /cancel|refund/i;
const RESHIP = /re-?ship|re-?send|re-?sent/i;
/** "1234-A-2" -> "1234-A": a mesma parte, enviada outra vez. */
const letterOf = (n: string) => /^#?(\d+-[A-Z]+)/i.exec(n)?.[1].toUpperCase() ?? "";
const orderOf = (p: WatchedPart) => /\d{3,}/.exec(p.shopifyNumber || p.number)?.[0] ?? "";
const day = (s: string) => s.slice(0, 10);

/**
 * Partes que repetem um artigo já enviado na mesma encomenda: criadas ou pagas depois de o primeiro sair. Duas partes
 * iguais compradas de uma vez são pagas antes do envio e não contam; uma parte diferente paga mais tarde também não.
 */
export function findReships(parts: WatchedPart[]): Reship[] {
  const byOrder = new Map<string, WatchedPart[]>();
  for (const p of parts) {
    const order = orderOf(p);
    if (!order) continue;
    const key = `${p.store}|${order}`;
    byOrder.set(key, [...(byOrder.get(key) ?? []), p]);
  }
  const out: Reship[] = [];
  for (const [key, ps] of byOrder) {
    const [store, order] = key.split("|");
    for (const p of ps) {
      if (GONE.test(p.status) || (p.refunded > 0 && p.refunded >= p.quote)) continue;
      const at = day(p.paidOn) || day(p.created);
      const again = ps.some(
        (q) => q !== p && Boolean(q.shippedOn) && at > day(q.shippedOn) && ((Boolean(p.item) && q.item === p.item) || (Boolean(letterOf(p.number)) && letterOf(q.number) === letterOf(p.number))),
      );
      if (again || RESHIP.test(p.status)) out.push({ store, order, number: p.number, amount: p.quote, paid: p.paid, at });
    }
  }
  return out.sort((a, b) => a.number.localeCompare(b.number));
}

/** Linhas de uma fatura da Mia que não são o imposto normal (por exemplo «REDELIVERY FEE»). */
export function extraInvoiceLines(f: { label: string; amount: number }): string[] {
  if (!(f.amount > 0)) return [];
  const lines = f.label.split(" + ").map((l) => l.trim()).filter(Boolean);
  const extra = lines.filter((l) => !/customs duty|^total/i.test(l));
  return extra.length || lines.some((l) => /customs duty/i.test(l)) ? extra : lines;
}
