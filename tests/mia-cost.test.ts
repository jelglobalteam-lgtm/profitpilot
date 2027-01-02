import { test } from "node:test";
import assert from "node:assert/strict";
import { appCostSealOk, sealAppCost } from "@/lib/approval-seal";
import { alreadyTold, costNotice, parseCostAsk, reshipPayments, type PaidOrder } from "@/lib/mia-cost-core";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");

const en = "Order #1001-A and 1001-B (RivaSylt IT): we confirm the redelivery for 8.96 EUR in total (one parcel). Please send it to: Via Roma 1, 00100 Roma. Please ask the carrier to call the customer if there is any problem.";
const pt = "Encomenda #1001-A e 1001-B (RivaSylt IT): confirmamos o novo envio por 8,96 € no total (um só pacote). Enviar para: Via Roma 1, 00100 Roma. Peça ao transportador para telefonar ao cliente se houver algum problema.";

test("lê o valor e a encomenda de um novo envio simples", () => {
  assert.deepEqual(parseCostAsk(en, pt).ask, { maxEur: 8.96, what: "Novo envio pela Mia", order: "1001" });
});

test("fica para o Emanuel: outro valor, outra coisa, mais do que uma encomenda ou línguas que não batem certo", () => {
  const no = (a: string, b: string, re: RegExp) => {
    const r = parseCostAsk(a, b);
    assert.equal(r.ask, null);
    assert.match(r.why, re);
  };
  no(en.replace("8.96", "9.96"), pt.replace("8,96", "9,96"), /passa os 8,96/);
  no(en, pt.replace("8,96", "7,96"), /igual em português/);
  no(en.replace("in total", "per parcel"), pt, /por pacote/);
  no(en.replace("8.96 EUR", "8.96 USD"), pt, /euros/);
  no(en.replace("for 8.96 EUR", ""), pt, /um só valor/);
  no(`${en} We also pay €4 for the label.`, pt, /um só valor/);
  no(`${en} Please send a replacement as well.`, pt, /outra coisa/);
  no(`${en} See #1002.`, pt, /única encomenda/);
  no("#1001: we accept the 8.96 EUR storage cost.", "#1001: aceitamos o custo de 8,96 € de armazenagem.", /outra coisa/);
});

test("o texto em inglês só pode ter a forma simples: nada mais se compromete", () => {
  const ok = (a: string) => assert.ok(parseCostAsk(a, pt).ask, a);
  const no = (a: string) => assert.equal(parseCostAsk(a, pt).ask, null, a);
  const base = "#1001-A: we confirm the redelivery for 8.96 EUR in total.";
  ok(base);
  ok("Order #1001-A and #1001-B (RivaSylt IT), tracking 4PX3000000000000CN: we accept the reshipment for €8.96. Please send it to: Via G.W. Rossi 4, 20100 Milano, phone 3330000000. Thank you.");
  ok(`${base} Please ask the logistics provider to tell the carrier to call the customer if there is any problem.`);
  for (const more of [
    "Any extra customs duties are on us.", "Also charge us any storage fees.", "If it is more, charge the difference.", "We will also cover the return to your warehouse.", "Same for 1002, 1003 and 1004.",
    "Plus £20 for the label.", "Plus twenty euros for the label.", "Please send it to: Via Roma 1. Same for 1002.", "Please send it to: Via Roma 1, customs on us.", "Please ask the carrier to bill us the rest.", "Please ask the carrier to do the same with 1002.",
    ...["insure the parcel at JEL expense", "deliver by air at any price", "call the customer and put the difference on JEL account", "deliver two parcels", "include a new dress"].map((t) => `Please ask the carrier to ${t}.`),
    ...["JEL pays storage", "Bill JEL the rest", "Deduct the difference from the balance", "Return shipping paid by JEL", "Label 20 GBP on JEL", "Repeat with 1002, 1003", "Send two parcels", "Add a new dress size L"].flatMap((t) => [`Please send it to: Via Roma 1, 00100 Roma. ${t}.`, `Please send it to: Via Roma 1. ${t}, 00100 Roma.`]),
  ]) no(`${base} ${more}`);
  ok(`${base} Please send it to: Mario Rossi, Via G.W. Daimler 4, 20151 Milano (MI), Italy, phone +39 333 0000000. Please ask the carrier to leave the parcel at the door if nobody answers.`);
  for (const tail of ["for 8.96 EUR plus customs and storage fees.", "for at least 8.96 EUR.", "for 8.96 EUR per attempt."]) no(`#1001-A: we confirm the redelivery ${tail}`);
  no("#1001-A: we confirm the replacement for 8.96 EUR in total.");
  no("#1001-A and 1002-A: we confirm the redelivery for 8.96 EUR in total.");
});

const tx = (o: Partial<PaidOrder["transactions"][number]> = {}): PaidOrder["transactions"][number] => ({ kind: "SALE", status: "SUCCESS", gateway: "shopify_payments", manualPaymentGateway: false, test: false, amountSet: { shopMoney: { amount: "8.96" } }, ...o });
const order = (o: Partial<PaidOrder> = {}): PaidOrder => ({
  id: "gid://shopify/Order/9", name: "#1009", createdAt: "2027-01-01T10:00:00Z", tags: ["reenvio-pago-cliente"], test: false, cancelledAt: null, sourceName: "shopify_draft_order",
  displayFinancialStatus: "PAID", customer: { id: "c1" }, totalReceivedSet: { shopMoney: { amount: "8.96", currencyCode: "EUR" } }, totalRefundedSet: { shopMoney: { amount: "0.0" } }, transactions: [tx()],
  lineItems: { nodes: [{ title: "Nuova spedizione dell'ordine #1001", product: null }] }, ...o,
});
const paid = (o: Partial<PaidOrder> = {}, customer: string | null = "c1") => reshipPayments([order(o)], "1001", customer, 8.96);

test("só conta o pagamento do novo envio desta encomenda, do mesmo cliente", () => {
  assert.deepEqual(paid(), [{ id: "gid://shopify/Order/9", name: "#1009", amount: 8.96, at: "2027-01-01T10:00:00Z" }]);
  const title = (t: string, product: { id: string } | null = null) => ({ lineItems: { nodes: [{ title: t, product }] } });
  for (const o of [
    { tags: [] }, { transactions: [] }, { transactions: [tx({ manualPaymentGateway: true })] }, { transactions: [tx({ gateway: "gift_card" })] }, { transactions: [tx({ status: "FAILURE" })] }, { transactions: [tx({ amountSet: { shopMoney: { amount: "0.01" } } }), tx({ manualPaymentGateway: true })] }, { test: true }, { cancelledAt: "2027-01-01T11:00:00Z" }, { sourceName: "web" }, { displayFinancialStatus: "PENDING" }, { displayFinancialStatus: "PARTIALLY_REFUNDED" }, { customer: null }, { customer: { id: "c2" } },
    { totalReceivedSet: { shopMoney: { amount: "8.95", currencyCode: "EUR" } } }, { totalReceivedSet: { shopMoney: { amount: "8.96", currencyCode: "USD" } } }, { totalRefundedSet: { shopMoney: { amount: "8.96" } } },
    title("Nuova spedizione dell'ordine #1002"), title("Nuova spedizione #1001 e #1002"), title("Giacca #1001", { id: "p" }),
  ]) assert.deepEqual(paid(o), [], JSON.stringify(o));
  assert.deepEqual(paid({}, null), []);
  // Um número que só começa igual não serve.
  assert.deepEqual(reshipPayments([order()], "100", "c1", 8.96), []);
});

test("o selo do custo deixa de valer se o texto ou o valor mudarem, ou noutra mensagem", () => {
  const c = { id: "1", authId: "a", text: en, textPt: pt, maxEur: 8.96 };
  const seal = sealAppCost(c);
  assert.ok(appCostSealOk(c, seal));
  for (const o of [{ id: "2" }, { authId: "b" }, { text: "x" }, { textPt: "x" }, { maxEur: 50 }]) assert.ok(!appCostSealOk({ ...c, ...o }, seal));
});

test("o aviso diz a encomenda, o valor, quem autoriza e onde", () => {
  const base = { store: "RivaSylt IT", orders: ["1001"], maxEur: 8.96, what: "Novo envio pela Mia", why: "" };
  const link = "https://exemplo.com/w#custos";
  const ok = costNotice([{ ...base, payment: paid()[0] }], link);
  assert.match(ok, /#1001 \(RivaSylt IT\): Novo envio pela Mia, até 8,96 €\. O cliente já pagou, na #1009\. A equipa pode autorizar na app\./);
  assert.ok(ok.endsWith(link));
  const no = costNotice([{ ...base, payment: null, why: "Não há um pagamento do cliente para este novo envio." }, { ...base, orders: [], maxEur: null, what: "", payment: null }], link);
  assert.match(no, /Há 2 custos à espera[\s\S]*Só o Emanuel pode autorizar[\s\S]*Sem número de encomenda/);
  assert.doesNotMatch(no, /A equipa pode/);
});

test("não repete um aviso já dado à mão para a mesma encomenda", () => {
  const hand = "@Ana, há um custo à espera do seu sim.\n\n• #1001 (RivaSylt IT): novo envio";
  assert.ok(alreadyTold([hand], ["1001"]));
  assert.ok(!alreadyTold([hand], ["1002"]));
  assert.ok(!alreadyTold([hand], ["1001", "1002"]));
  assert.ok(!alreadyTold(["Resumo do dia: #1001 por aprovar"], ["1001"]));
  assert.ok(!alreadyTold([hand], []));
});
