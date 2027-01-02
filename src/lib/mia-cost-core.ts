import { PER_ORDER, amountsIn, eur, isReshipText, scanMiaCost } from "@/lib/cost-guard-core";
import { subjects } from "@/lib/mia-asked-core";

/**
 * Que custos à Mia se autorizam na app (Emanuel, 02/01/2027). A app tem uma só conta, usada por ele e pela equipa, e não sabe
 * quem carrega no botão. Por isso só deixa autorizar o que não sai da empresa: um novo envio que o cliente já pagou, confirmado
 * no Shopify. Os outros custos continuam a precisar das palavras dele na conversa. Funções puras: quem lê e grava é mia-cost.ts.
 */

/** O preço de um novo envio que ele aceita. Um valor acima deste é sempre decisão dele. */
export const RESHIP_MAX_EUR = 8.96;
/** Etiqueta da encomenda à parte em que o cliente paga o novo envio (nasce de uma encomenda provisória nossa). */
export const RESHIP_PAID_TAG = "reenvio-pago-cliente";

export type CostAsk = { maxEur: number; what: string; order: string };
type Parsed = { ask: CostAsk | null; why: string; orders: string[]; maxEur: number | null };

/**
 * O custo que o pedido aceita. Só serve um pedido simples: um novo envio, de uma encomenda, com um valor em euros, igual nas
 * duas línguas. Na dúvida não há autorização na app.
 */
export function parseCostAsk(text: string, textPt: string): Parsed {
  const orders = subjects(text).orders;
  const ptOrders = subjects(textPt).orders;
  const en = scanMiaCost(text);
  const pt = scanMiaCost("", textPt);
  const amounts = amountsIn(text);
  const ptAmounts = amountsIn(textPt);
  const maxEur = amounts.length === 1 ? amounts[0] : null;
  const no = (why: string): Parsed => ({ ask: null, why, orders, maxEur });
  if (orders.length !== 1 || ptOrders.length !== 1 || ptOrders[0] !== orders[0]) return no("Só se autoriza na app um pedido sobre uma única encomenda, a mesma em português e em inglês.");
  if (/[$]|\b(?:usd|dollars?)\b|dólar/iu.test(`${text}\n${textPt}`)) return no("O valor não está em euros.");
  if (maxEur === null || ptAmounts.length !== 1 || Math.abs(ptAmounts[0] - maxEur) >= 0.005) return no("O texto tem de dizer um só valor em euros, igual em português e em inglês.");
  if (PER_ORDER.test(text) || PER_ORDER.test(textPt)) return no("O valor é por pacote ou por encomenda, e não o total.");
  if (en.accepts.length !== 1 || pt.accepts.length !== 1 || en.maybe.length || pt.maybe.length || !isReshipText(en.accepts[0])) return no("O texto aceita outra coisa além de um novo envio.");
  if (!amountsIn(en.accepts[0]).length || !amountsIn(pt.accepts[0]).length) return no("O valor não está na frase que aceita o novo envio.");
  if (maxEur <= 0 || maxEur > RESHIP_MAX_EUR + 0.005) return no(`O valor passa os ${eur(RESHIP_MAX_EUR)} de um novo envio.`);
  return { ask: { maxEur, what: "Novo envio pela Mia", order: orders[0] }, why: "", orders, maxEur };
}

/** Uma encomenda do Shopify, só com o que prova (ou não) o pagamento. */
export type PaidOrder = {
  id: string;
  name: string;
  createdAt: string;
  tags: string[];
  test: boolean;
  cancelledAt: string | null;
  sourceName: string | null;
  displayFinancialStatus: string | null;
  customer: { id: string } | null;
  totalReceivedSet: { shopMoney: { amount: string; currencyCode: string } };
  totalRefundedSet: { shopMoney: { amount: string } };
  lineItems: { nodes: { title: string; product: { id: string } | null }[] };
};

export type Payment = { id: string; name: string; amount: number; at: string };

/** Pagamentos do novo envio desta encomenda: linha nossa com o número dela, do mesmo cliente, pagos e não devolvidos. */
export function reshipPayments(orders: PaidOrder[], order: string, customerId: string | null | undefined, maxEur: number): Payment[] {
  if (!customerId) return [];
  return orders
    .filter((o) => {
      const line = o.lineItems.nodes.length === 1 ? o.lineItems.nodes[0] : null;
      const cited = line ? [...line.title.matchAll(/#(\d+)/g)].map((m) => m[1]) : [];
      const kept = Number(o.totalReceivedSet.shopMoney.amount) - Number(o.totalRefundedSet.shopMoney.amount);
      return (
        o.tags.includes(RESHIP_PAID_TAG) &&
        o.sourceName === "shopify_draft_order" &&
        !o.test &&
        !o.cancelledAt &&
        o.displayFinancialStatus === "PAID" &&
        o.customer?.id === customerId &&
        // Uma linha sem artigo só se escreve numa encomenda provisória: um cliente não a consegue criar.
        line?.product === null &&
        cited.length === 1 &&
        cited[0] === order &&
        o.totalReceivedSet.shopMoney.currencyCode === "EUR" &&
        kept >= maxEur - 0.005
      );
    })
    .map((o) => ({ id: o.id, name: o.name, amount: Number(o.totalReceivedSet.shopMoney.amount), at: o.createdAt }))
    .sort((a, b) => a.at.localeCompare(b.at));
}

/** O que o ecrã e o aviso do grupo mostram de um custo retido. */
export type CostCheck = { store: string; orders: string[]; maxEur: number | null; what: string; payment: Payment | null; why: string };

/** Como a equipa escreve os avisos à mão; serve para não repetir um que já foi dado. */
const TOLD = /custo à espera/i;
export const alreadyTold = (texts: string[], orders: string[]): boolean =>
  orders.length > 0 && orders.every((n) => texts.some((t) => TOLD.test(t) && new RegExp(`#${n}(?!\\d)`).test(t)));

/** O aviso no grupo da equipa: encomenda, o que se paga, valor, quem o pode autorizar e onde. */
export function costNotice(items: CostCheck[], link: string): string {
  const lines = items.map((c) => {
    const orders = c.orders.length ? c.orders.map((n) => `#${n}`).join(", ") : "Sem número de encomenda";
    const value = c.maxEur === null ? "valor por confirmar no texto" : `até ${eur(c.maxEur)}`;
    const who = c.payment ? `O cliente já pagou, na ${c.payment.name}. A equipa pode autorizar na app.` : `Só o Emanuel pode autorizar, por escrito, na conversa com o Chefe. ${c.why}`;
    return `• ${orders}${c.store ? ` (${c.store})` : ""}: ${c.what || "custo da Mia"}, ${value}. ${who}`;
  });
  return `${items.length === 1 ? "Há um custo à espera" : `Há ${items.length} custos à espera`} de autorização. Até lá, a mensagem para a Mia não segue.\n\n${lines.join("\n")}\n\nVer na app: ${link}`;
}
