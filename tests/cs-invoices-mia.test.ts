import { test } from "node:test";
import assert from "node:assert/strict";
import { checkInvoices, ledgerIssues, type InvoiceView } from "../src/lib/cs-invoices.ts";

// Dados inventados, só com o formato das faturas reais.
const base: InvoiceView = {
  id: "x", kind: "mia_imposto", number: "F", issueDate: "2099-01-10T00:00:00Z", dueDate: null, currency: "EUR",
  amount: 10, paid: true, quantity: 2, orderFrom: null, orderTo: null, miaBalance: null, periodFrom: null, periodTo: null,
  lines: [], notes: "", appSpend: null, storeName: "loja-a", rangeText: "", label: "EU Customs Duty",
};
const inv = (o: Partial<InvoiceView>): InvoiceView => ({ ...base, ...o });

test("intervalos sobrepostos já não são aviso: são partes da mesma encomenda em dias diferentes", () => {
  const a = inv({ id: "a", number: "F1", orderFrom: 2001, orderTo: 2010, rangeText: "#2001-A - #2010-A" });
  const b = inv({ id: "b", number: "F2", issueDate: "2099-01-11T00:00:00Z", orderFrom: 2005, orderTo: 2012, rangeText: "#2005-B - #2012-A" });
  assert.equal(checkInvoices([a, b]).filter((i) => /duas vezes|sobrep/.test(i.message)).length, 0);
});

test("o mesmo intervalo exato na mesma loja é possível cobrança dupla; noutra loja não", () => {
  const a = inv({ id: "a", number: "F1", orderFrom: 2001, orderTo: 2001, quantity: 1, amount: 5, rangeText: "#2001-A - #2001-A" });
  const b = inv({ id: "b", number: "F2", issueDate: "2099-01-11T00:00:00Z", orderFrom: 2001, orderTo: 2001, quantity: 1, amount: 5, rangeText: "#2001-A - #2001-A" });
  const dup = checkInvoices([a, b]).filter((i) => /duas vezes/.test(i.message));
  assert.equal(dup.length, 1);
  assert.match(dup[0].ask ?? "", /charged twice/);
  assert.equal(checkInvoices([a, { ...b, storeName: "loja-b" }]).filter((i) => /duas vezes/.test(i.message)).length, 0);
});

test("lacunas contam-se por loja (cada loja tem a sua numeração)", () => {
  const a = inv({ id: "a", number: "F1", orderFrom: 2001, orderTo: 2010 });
  const b = inv({ id: "b", number: "F2", storeName: "loja-b", orderFrom: 2011, orderTo: 2020 });
  const c = inv({ id: "c", number: "F3", storeName: "loja-b", issueDate: "2099-01-12T00:00:00Z", orderFrom: 2030, orderTo: 2031 });
  const gaps = checkInvoices([a, b, c]).filter((i) => i.message.startsWith("Faltam faturas"));
  assert.equal(gaps.length, 1);
  assert.match(gaps[0].message, /#2021 a #2029 \(loja loja-b\)/);
});

test("fatura que não é só imposto pede confirmação de cada linha e não é comparada com a tarifa", () => {
  const f = inv({ number: "F9", quantity: 1, amount: 40, label: "Product Sourcing Cost + EU Customs Duty + Total Amount Due" });
  const issues = checkInvoices([f]);
  assert.ok(issues.some((i) => /não é só imposto/.test(i.message)));
  assert.ok(!issues.some((i) => /por encomenda, acima/.test(i.message)));
});

test("tarifa zero (loja fora da UE) não é aviso", () => {
  assert.equal(checkInvoices([inv({ amount: 0, quantity: 3 })]).filter((i) => /acima da tarifa/.test(i.message)).length, 0);
});

test("conta de saldo da Mia abaixo do certo gera aviso com mensagem em inglês; a favor não", () => {
  const out = ledgerIssues([
    { at: "2099-01-10T10:00:00Z", expr: "50-3-3-6", stated: 36.4, computed: 38 },
    { at: "2099-01-11T10:00:00Z", expr: "10-5", stated: 5.5, computed: 5 },
    { at: "2099-01-12T10:00:00Z", expr: "10-5", stated: 5, computed: 5 },
  ]);
  assert.equal(out.length, 1);
  assert.match(out[0].message, /1,60 €|1.60 €/);
  assert.match(out[0].ask ?? "", /correct the balance by 1\.60 EUR/);
});
