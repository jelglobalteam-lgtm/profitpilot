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
 * O texto em inglês, que é o que compromete a empresa, tem de ser todo este: a encomenda, a frase que aceita o valor, a morada e um
 * recado ao transportador. Procurar frases proibidas não chega («any customs duties are on us»): o que não está aqui não passa.
 */
const HEAD =
  /^(?:Order )?#(\d{3,6})(?:-[A-Z])?(?:(?:, | and | & )#?\1-[A-Z])*(?: \([\p{L}& ]{2,30}\))?(?:,? tracking [A-Z0-9]{8,40})?(?:,? last mile [A-Za-z]{2,15} [A-Z0-9]{6,40})?[:.] we (?:confirm|accept|agree to) the (?:re-?delivery|re-?shipment|new delivery|new shipment) (?:for|at) (?:€ ?\d+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})? ?(?:EUR|€))(?: in total)?(?: \(one parcel\))?\.(?= |$)/iu;
/** «Nome, Rua 1, 00100 Roma (RM), Italy, phone 333…»: partes contadas e por esta ordem, sem lugar para outra frase. */
const ADDRESS =
  /^ (?:Please )?(?:send|ship|deliver|resend|reship|redeliver) (?:it|the parcel) to:? ((?:[^,:;]{2,50}, )?[^,:;]{3,60}), (?:\d{4,5}|[A-Z]{1,2}\d[A-Z\d]? ?\d[A-Z]{2}) ([\p{L}' -]{2,40})(?: \([A-Z]{2}\))?(?:, (?:Italy|Italia|Germany|Austria|Switzerland|Netherlands|Belgium|United Kingdom|UK))?(?:, phone \+?\d[\d ]{6,16})?\.?(?= Please ask | Thank you|$)/u;
/** Nas partes livres da morada: nem uma segunda frase (depois de uma palavra com ponto), nem palavras de um compromisso. */
const SECOND_SENTENCE = /(?:\p{L}{4,}|\d)[.!?]\s/u;
const NOT_ADDRESS =
  /[€$£#!?]|(?<!\p{L})(?:we|us|our|you|jel|same|also|plus|any|if|will|for|with|more|other|orders?|please|and|extra|add|repeat|send|ship|deliver\p{L}*|insur\p{L}*|parcels?|labels?|costs?|fees?|charg\p{L}*|pa(?:y|ys|id)|bill\p{L}*|cover\p{L}*|deduct\p{L}*|difference|balance|customs|dut(?:y|ies)|tax\p{L}*|storage|return\p{L}*|eur|euros?|gbp|usd|pounds?|dollars?)(?!\p{L})/iu;
/** O recado ao transportador só pode ser um destes: um texto livre aqui podia pedir outro serviço. */
const ASKS = "(?:call the customer(?: (?:if there is any problem|if there is a problem|before (?:the )?delivery))?|leave the parcel (?:in|at) the (?:building entrance|entrance|door|porch|reception)(?: if nobody answers)?)";
const NOTE = new RegExp(`^ Please ask (?:the|your) (?:(?:logistics provider|agent) to tell the (?:carrier|courier)|carrier|courier) to ${ASKS}(?:,? and (?:to )?${ASKS})?\\.(?= |$)`, "iu");

function onlyReship(text: string): boolean {
  let rest = text.replace(/\s+/g, " ").trim();
  const head = HEAD.exec(rest);
  if (!head) return false;
  rest = rest.slice(head[0].length);
  const address = ADDRESS.exec(rest);
  if (address) {
    if ([address[1], address[2]].some((t) => SECOND_SENTENCE.test(t) || NOT_ADDRESS.test(t))) return false;
    rest = rest.slice(address[0].length);
  }
  const note = NOTE.exec(rest);
  if (note) rest = rest.slice(note[0].length);
  return /^(?: Thank you[.!]?)?$/i.test(rest);
}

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
  if (!onlyReship(text)) return no("O texto em inglês não está na forma simples que se pode autorizar na app.");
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
  transactions: { kind: string; status: string; gateway: string | null; manualPaymentGateway: boolean; test: boolean; amountSet: { shopMoney: { amount: string } } }[];
  lineItems: { nodes: { title: string; product: { id: string } | null }[] };
};

export type Payment = { id: string; name: string; amount: number; at: string };

/** O que entrou mesmo pelo pagamento da loja. Um cartão-oferta também o podemos emitir nós: não conta. */
const received = (o: PaidOrder) =>
  o.transactions
    .filter((t) => ["SALE", "CAPTURE"].includes(t.kind) && t.status === "SUCCESS" && !t.manualPaymentGateway && !t.test && t.gateway !== "gift_card")
    .reduce((sum, t) => sum + Number(t.amountSet.shopMoney.amount), 0);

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
        // «Marcar como paga» à mão também dá PAID: só conta dinheiro que entrou pelo pagamento da loja.
        received(o) >= maxEur - 0.005 &&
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
