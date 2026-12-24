import { test } from "node:test";
import assert from "node:assert/strict";
import { amountConfirmed, checkCostAuthorization, costInCase, miaApprovalBlocker, moneyClaim, moneyMutations, quoteGaps, repliesAsPaid, scanMiaCost, scanReplyPromises, specialRequestCostBlocker, spokenAmount, type CostAuthorization } from "../src/lib/cost-guard-core.ts";

const accepts = (en: string, pt = "") => scanMiaCost(en, pt).accepts.length > 0;
const maybe = (en: string, pt = "") => scanMiaCost(en, pt).maybe.length > 0;

test("aceitar um valor é um custo, em inglês e em português", () => {
  for (const s of [
    "#9001 and #9002: we want both redelivered. €7.50 per order is fine.",
    "We confirm the redelivery.",
    "We accept the fee of 7,50 €.",
    "OK, please go ahead with the reshipment.",
    "You can charge €7.50 on the next invoice.",
    "We'll pay the extra cost.",
  ]) assert.ok(accepts(s), s);
  for (const s of ["Aceitamos 7,50 € por encomenda.", "Está bem, 7,50 € por pacote está bem.", "Autorizamos o reenvio.", "Podem cobrar 7,50 €."]) assert.ok(accepts("x", s), s);
});

test("a aceitação só numa das línguas também conta", () => {
  assert.ok(accepts("€7.50 is fine.", "Por favor avancem quando puderem."));
  assert.ok(accepts("Please check #9001.", "Aceitamos o custo de 7,50 €."));
});

test("perguntar, recusar, pedir crédito ou falar do que já se pagou não aceita nada", () => {
  for (const s of [
    "What is the exact resend cost for each order?",
    "If it costs more, tell us before you go ahead.",
    "We do not accept the €7.50 fee.",
    "Please credit the €15.",
    "We paid €15 on 03/12 for both parts.",
    "Has the parcel left the warehouse?",
    "Has the replacement for #9001 been accepted?",
    "These special requests have not been answered yet: 9001-A. Please check them and reply there today.",
  ]) assert.ok(!accepts(s), s);
  assert.deepEqual(scanMiaCost("Please credit the €15. Has #9001 left the warehouse?"), { accepts: [], maybe: [] });
});

test("um reenvio pedido sem aceitar custo fica por confirmar; dito gratuito, não", () => {
  assert.ok(maybe("#9001: please send the product again."));
  assert.ok(maybe("Please send a replacement to the same address."));
  assert.ok(maybe("x", "Por favor reenviar a encomenda #9001."));
  assert.deepEqual(scanMiaCost("x", "1. #9001: por favor enviar o produto outra vez.\n2. #9002: já saiu?").maybe, ["#9001: por favor enviar o produto outra vez."]);
  assert.ok(!maybe("Send the right jacket again, free of charge."));
  assert.ok(!maybe("Please do not resend the parcel."));
});

const now = new Date("2026-12-23T12:00:00Z");
const cost = (o: Partial<CostAuthorization> = {}): CostAuthorization => ({
  maxEur: 15, what: "Nova entrega", orders: ["9001", "9002"], quote: "Sim, paga 7,50 € por cada uma, #9001 e #9002", saidAt: "2026-12-23T10:00:00Z", messageId: "cmsg_abcdefgh1", ...o,
});
const text = "#9001 and #9002: €7.50 per order is fine.";

test("autorização: o valor por encomenda conta por cada encomenda", () => {
  assert.equal(checkCostAuthorization({ text, cost: cost(), now }), null);
  assert.match(checkCostAuthorization({ text, cost: cost({ maxEur: 7.5 }), now }) ?? "", /aceita 15,00 €/);
});

test("autorização: recusa o que ele não disse", () => {
  const no = (o: Partial<CostAuthorization>, re: RegExp) => assert.match(checkCostAuthorization({ text, cost: cost(o), now }) ?? "", re);
  no({ maxEur: 0 }, /valor máximo/);
  no({ maxEur: 40 }, /passa o que ele escreveu/);
  no({ quote: "" }, /palavras exatas/);
  no({ quote: "Não pago isso" }, /não autorizam/);
  no({ quote: "Sim, 15 € na #9001" }, /não falam de #9002/);
  no({ messageId: "ok" }, /id da mensagem/);
  no({ saidAt: "2026-12-10T10:00:00Z" }, /7 dias/);
  no({ saidAt: "2026-12-24T10:00:00Z" }, /futuro/);
  no({ orders: ["9003"] }, /não fala de #9003/);
  no({ orders: [] }, /encomendas/);
});

test("diz o que falta nas palavras dele", () => {
  assert.equal(quoteGaps(cost()), "");
  assert.match(quoteGaps(cost({ quote: "Sim, pode ser" })), /o valor nem a encomenda/);
});

test("aprovação: custo só com o valor escrito, dúvida só depois de confirmada, aceitação sem autorização nunca", () => {
  const row = { text, textPt: "", cost: { maxEur: 15 } };
  assert.match(miaApprovalBlocker(row, {}) ?? "", /escreva o valor/);
  assert.match(miaApprovalBlocker(row, { amount: "7,50" }) ?? "", /escreva o valor/);
  assert.equal(miaApprovalBlocker(row, { amount: "15,00" }), null);
  assert.match(miaApprovalBlocker({ text }, { amount: "15", seen: true }) ?? "", /sem a sua autorização/);
  const doubt = { text: "#9001: please send the product again." };
  assert.match(miaApprovalBlocker(doubt, {}) ?? "", /pode ter um custo/);
  assert.equal(miaApprovalBlocker(doubt, { seen: true }), null);
  assert.equal(miaApprovalBlocker({ text: "Has #9001 left?" }, {}), null);
  assert.equal(miaApprovalBlocker({ kind: "envio_junto", text: "Once B is paid, ship both." }, {}), null);
});

test("valor escrito com vírgula, ponto ou símbolo", () => {
  assert.ok(amountConfirmed("26,88 €", 26.88));
  assert.ok(amountConfirmed("26.88", 26.88));
  assert.ok(!amountConfirmed("26", 26.88));
  assert.ok(!amountConfirmed("", 0));
});

test("emails: promessas que nos custam dinheiro", () => {
  for (const s of [
    "Provvediamo a una nuova spedizione, senza costi per lei.",
    "Le proponiamo di inviarle una nuova giacca, senza alcun costo per lei.",
    "Wir senden Ihnen kostenlos einen neuen Artikel.",
    "We will send you a replacement next week.",
    "Wij sturen het artikel gratis naar u toe.",
    "Procederemo con il rimborso totale.",
  ]) assert.equal(scanReplyPromises(s).length, 1, s);
});

test("emails: o funil, a política de devolução e o reembolso já confirmado não pedem outra autorização", () => {
  for (const s of [
    "Le proponiamo, a sua scelta, un rimborso parziale del 10% oppure un credito del 50% da utilizzare nel nostro negozio.",
    "Dopo aver ricevuto e verificato l'articolo, effettueremo il rimborso totale.",
    "Non possiamo organizzare il ritiro a nostro carico né l'invio di un'altra giacca.",
    "La spedizione è gratuita.",
    "La sua richiesta di rimborso è stata registrata.",
    "https://example.com/policies/refund-policy",
  ]) assert.deepEqual(scanReplyPromises(s), [], s);
  assert.deepEqual(scanReplyPromises("Procederemo con il rimborso parziale del 10%.", "confirmada"), []);
});

test("conector do Shopify: reconhece operações de dinheiro onde quer que estejam", () => {
  assert.deepEqual(moneyMutations("mutation { refundCreate(input: {}) { refund { id } } }"), ["refundCreate"]);
  assert.deepEqual(moneyMutations("fragment F on Order { id }\nmutation M { a: orderCancel(orderId: 1) { job { id } } }"), ["orderCancel"]);
  assert.deepEqual(moneyMutations("mutation { draftOrderCreate(input: {}) { draftOrder { id } } }"), []);
  assert.deepEqual(moneyMutations("query { orders(first: 1) { nodes { id } } } # refundCreate mutation"), []);
});

test("pedido ao fornecedor: o que nos pode ser cobrado precisa das palavras dele; aceitar um custo, nunca", () => {
  const r = { category: "outro", description: "Please send the right jacket again.", quote: "", saidAt: "", messageId: "" };
  const ok = { quote: "Reenviem o casaco", saidAt: "2026-12-23T10:00:00Z", messageId: "cmsg_abcdefgh1" };
  assert.match(specialRequestCostBlocker(r, now) ?? "", /pode ser-nos cobrado/);
  assert.match(specialRequestCostBlocker({ ...r, description: "Send it again, free of charge." }, now) ?? "", /pode ser-nos cobrado/);
  assert.equal(specialRequestCostBlocker({ ...r, ...ok }, now), null);
  assert.match(specialRequestCostBlocker({ ...r, ...ok, description: "We accept the fee of €7.50." }, now) ?? "", /nunca se aceitam/);
  assert.match(specialRequestCostBlocker({ ...r, category: "mudar_tamanho_variante", description: "Change to size L." }, now) ?? "", /cobrado/);
  assert.equal(specialRequestCostBlocker({ ...r, description: "Please send us the proof of delivery." }, now), null);
});

test("aprovação por palavras: só com o valor dito", () => {
  assert.equal(spokenAmount("Sim, 15 € está aprovado", 15), "15");
  assert.equal(spokenAmount("Sim, aprovado", 15), null);
  assert.equal(spokenAmount("Sim, 15 €", null), null);
});

test("emails: falar do transportador ou de um envio pago pelo cliente não é um gasto nosso", () => {
  for (const s of [
    "Per concordare una nuova consegna può contattare direttamente il corriere:",
    "Il corriere aveva programmato una nuova consegna per lunedì.",
    "Il pacco ripartirà per la nuova consegna.",
    "Possiamo organizzare una nuova spedizione, con un costo di 7,50 €.",
  ]) assert.deepEqual(scanReplyPromises(s), [], s);
  for (const s of [
    "Le invieremo una nuova giacca, senza alcun costo per lei.",
    "Organizziamo una nuova spedizione con un costo di 7,50 € a nostro carico.",
    "Chiediamo noi una nuova consegna a quell'indirizzo.",
    "Le invieremo un nuovo paio e può contattare direttamente il corriere per la consegna.",
    "Le spediremo un nuovo articolo e per organizzare la consegna il corriere la contatterà.",
    "Abbiamo organizzato il reinvio del pacco e per la nuova consegna riceverà un nuovo codice.",
    "Procederemo con una nuova spedizione con un costo di 7 € che copriremo noi.",
    "Per la nuova spedizione il costo è a carico nostro.",
    "Una nuova spedizione partirà domani: per organizzare la consegna sarà contattata dal corriere.",
    "Ho organizzato una nuova spedizione e il corriere la contatterà per concordare la consegna.",
    "Verrà effettuata una nuova spedizione e il corriere ha programmato la consegna per lunedì.",
    "Riceverà una nuova spedizione e per concordare la consegna il corriere la può contattare.",
  ]) assert.equal(scanReplyPromises(s).length, 1, s);
});

test("o máximo já escrito no caso usa-se sem o perguntar", () => {
  assert.equal(costInCase("Reenviamos? CUSTO: até 7,50 €. Falta a morada."), 7.5);
  assert.equal(costInCase("Sem custo. Respondemos assim?"), 0);
  assert.equal(costInCase("CUSTO: até 7,50 €, ou custo de 15 € com expresso."), null);
  for (const s of [
    "Custa dinheiro: 12,40 €. O cliente aceitou o reembolso.",
    "Sem custo. Se quiser reenviar, custa 30 €.",
    "Sem custo. A Mia pede 10 dólares.",
    "CUSTO: até 7,50 €. Por cada par, e são 3.",
    "Não autorizar CUSTO: até 7,50 €.",
    "CUSTO: até 40 € + 7,50 € de portes.",
    "CUSTO: até 5 € a 12 €.",
    "CUSTO: até 7,50 €. Mais 12 € se for expresso.",
    "O cliente recusou o custo de 9,90 €.",
    "CUSTO se decidir reenviar: até 21,75 €.",
  ]) assert.equal(costInCase(s), null, s);
  for (const s of ["", "Respondemos assim?", "O cliente pagou 80,00 €.", "O reenvio é sem custo?"]) assert.equal(costInCase(s), null, s);
});

test("emails que dão o dinheiro ou o crédito como feito só saem depois de pago", () => {
  for (const s of [
    "Abbiamo effettuato il rimborso parziale del 10% (12.40 €) sul metodo di pagamento originale.",
    "Come concordato, abbiamo effettuato un rimborso.",
    "Procederemo con il rimborso parziale del 10%.",
    "Come da sua richiesta, le riconosciamo un credito del 50% sul prossimo acquisto.",
    "Il credito sarà caricato sul suo account entro oggi.",
    "Abbiamo emesso il credito del 50%, pari a 20,00 €.",
    "Abbiamo effettuato l'accredito del credito.",
    "Le abbiamo accreditato la differenza di 5,00 € come credito.",
    "Il credito del 50% sarà applicato automaticamente al prossimo ordine.",
    "Abbiamo preso nota della sua scelta: rimborso parziale.",
    "Le abbiamo rimborsato l'importo e non deve restituire nulla.",
    "Il rimborso è stato emesso oggi e lo vedrà quando la banca lo registra.",
    "È stato emesso un credito di 20,00 €.",
    "We have issued your partial refund of 10%.",
    "Your store credit has been added to your account.",
    "We will refund £12.40 to your card today.",
    "Wir haben Ihnen den Betrag heute erstattet.",
    "Ihre Gutschrift wurde heute gebucht.",
    "Wij hebben het bedrag teruggestort.",
    "Het tegoed is toegevoegd aan uw account.",
  ]) assert.equal(repliesAsPaid(s), true, s);
});

test("ofertas por aceitar, pedidos registados e condições não esperam por pagamento", () => {
  for (const s of [
    "Le proponiamo, a sua scelta, un rimborso parziale del 10% oppure un credito del 50% da utilizzare nel nostro negozio.",
    "Manteniamo la nostra offerta: un rimborso parziale del 10% oppure un credito del 50%.",
    "Le opzioni che possiamo offrirle sono un rimborso parziale o un credito.",
    "Tenere la giacca, con un rimborso parziale del 10% oppure un credito.",
    "Our offer remains a partial refund of 10% or a store credit of 50%.",
    "Dopo aver ricevuto e verificato l'articolo, effettueremo il rimborso totale.",
    "Il rimborso viene effettuato dopo il ricevimento della merce.",
    "The credit already received can be used on your next order.",
    "Se accetta, procederemo con il rimborso parziale.",
    "Ci confermi la sua scelta e procederemo con il rimborso.",
    "Abbiamo inviato la sua richiesta di rimborso al reparto competente.",
    "Non abbiamo ancora effettuato il rimborso.",
    "Le offriamo il codice 20RIVA per il prossimo acquisto.",
    "La ringraziamo per la pazienza e restiamo a disposizione.",
  ]) assert.equal(repliesAsPaid(s), false, s);
});

test("o dinheiro dado como certo segura o email, mesmo com um verbo que não se conhece ou um prazo com «or», «of» e «oder»", () => {
  for (const s of [
    "abbiamo annullato il suo ordine e rimborsato l'intero importo.",
    "Abbiamo provveduto al rimborso di 12,40 €.",
    "We have cancelled your order and issued a full refund.",
    "We will refund £12.40 within 5 or 7 working days.",
    "Abbiamo proceduto con il rimborso.",
    "Riceverà il rimborso entro 5 giorni.",
    "Your refund is on its way.",
    "Wij betalen € 12,40 terug binnen 3 of 5 werkdagen.",
    "Wir erstatten Ihnen 12,40 € in 5 oder 7 Werktagen.",
    "L'importo rimborsato è di 12,40 €, al netto degli oneri.",
    "Procederemo con il rimborso parziale del 10%, pari a 12,40 €.",
    "Le rimborseremo 12,40 € appena possibile.",
    "Come da lei scelto, le riconosciamo un credito del 50%.",
    "Riceverà una conferma quando il rimborso sarà stato effettuato.",
    "Il suo credito del 50% è già attivo.",
    "Abbiamo provveduto al rimborso, come da nostra politica di rimborso.",
    "Le rimborseremo 12,40 €, se ha domande ci scriva.",
    "Il rimborso arriva dopo 5 giorni lavorativi.",
    "Le abbiamo accreditato la differenza di prezzo.",
    "Abbiamo effettuato il rimborso: non deve restituire nulla.",
    "Het tegoed staat als tegoed op uw account.",
  ]) assert.equal(repliesAsPaid(s), true, s);
  for (const s of [
    "Le proponiamo, a sua scelta, un rimborso parziale del 10% oppure un credito del 50%.",
    "Dopo il ricevimento e la verifica le rimborseremo l'intero importo pagato.",
    "Restano validi il rimborso parziale del 20% oppure il credito del 75%.",
    "Il rimborso viene effettuato dopo aver ricevuto e verificato gli articoli.",
    "Abbiamo preso nota anche della sua richiesta di rimborso.",
    "In questo momento non possiamo procedere con il rimborso.",
    "Può consultare qui la nostra politica di rimborso.",
    "Abbiamo preso nota che considera insufficiente il rimborso del 10% e che non desidera un credito.",
    "Our offer remains a partial refund of 10% or a store credit of 50%.",
    "You can receive a full refund once we have received and checked it.",
    "Tenere la giacca, con un rimborso parziale del 10% oppure un credito del 50%.",
    "Non possiamo riconoscerle un rimborso del 60 o 70% tenendo l'articolo.",
    "Se Klarna le ha comunicato un rimborso, la preghiamo di inviarci quella comunicazione.",
    "La sua richiesta di rimborso è stata registrata.",
    "Le offriamo il codice 20RIVA, con il 20% di sconto.",
    "Vuole un rimborso parziale del 20%?",
    "Wir bieten Ihnen eine Teilerstattung von 10 % oder eine Gutschrift von 50 % an.",
    "Wij bieden u een gedeeltelijke terugbetaling van 10% of een tegoed van 50%.",
    "Nach Erhalt der Ware erstatten wir den Betrag.",
    "Non offriamo il pagamento in contrassegno.",
    "Dopo averlo ricevuto, potrà restituire l'articolo entro 30 giorni.",
  ]) assert.equal(moneyClaim(s), null, s);
  for (const s of ["Il suo ordine è stato annullato e rimborsato.", "Il rimborso di 12,40 € è in arrivo.", "Le abbiamo riaccreditato 12,40 €.", "Your refund is on its way."]) {
    assert.equal(moneyClaim(s), "feito", s);
    assert.equal(scanReplyPromises(s).length, 1, s);
  }
  // Sem compensação no caso não há botão: pede-se o máximo antes de aprovar.
  assert.equal(scanReplyPromises("Abbiamo effettuato il rimborso di 12,40 €.").length, 1);
  assert.deepEqual(scanReplyPromises("Abbiamo effettuato il rimborso di 12,40 €.", "executada"), []);
});
