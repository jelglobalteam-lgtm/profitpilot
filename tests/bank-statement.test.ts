import { test } from "node:test";
import assert from "node:assert/strict";
import { matchPayments, parseBankStatement, parseMoney } from "../src/lib/bank-statement.ts";
import { bankRechargeIssues } from "../src/lib/cs-invoices.ts";

// Extratos inventados, só com formatos habituais.
test("valores em formatos diferentes", () => {
  assert.equal(parseMoney("-1,234.56"), -1234.56);
  assert.equal(parseMoney("(20.00)"), -20);
  assert.equal(parseMoney("1.234,56 €"), 1234.56);
  assert.equal(parseMoney("$-7.5"), -7.5);
  assert.equal(parseMoney("abc"), null);
});

test("extrato em inglês, datas MM/DD e coluna de valor", () => {
  const csv = `Date,Description,Amount,Currency
12/03/2099,"Payee One, Inc",-100.00,USD
12/15/2099,Card refund,25.00,USD`;
  const l = parseBankStatement(csv);
  assert.ok(l);
  assert.deepEqual(l[0], { date: "2099-12-03", amount: -100, currency: "USD", description: "Payee One, Inc" });
  assert.equal(l[1].amount, 25);
});

test("extrato em português, separador ; e colunas de débito e crédito", () => {
  const csv = `Data;Descrição;Débito;Crédito
03/12/2099;Transferência A;150,00;
04/12/2099;Entrada B;;80,00`;
  const l = parseBankStatement(csv, "EUR");
  assert.ok(l);
  assert.deepEqual(l.map((x) => [x.date, x.amount, x.currency]), [["2099-12-03", -150, "EUR"], ["2099-12-04", 80, "EUR"]]);
});

test("texto sem cabeçalho de extrato devolve null", () => {
  assert.equal(parseBankStatement("olá\nnada aqui"), null);
});

test("cada saída serve um só pagamento; fora do período do extrato não se avalia", () => {
  const bank = [
    { date: "2099-11-24", amount: -100, currency: "USD", description: "" },
    { date: "2099-11-30", amount: -50, currency: "USD", description: "" },
  ];
  const m = matchPayments(
    [
      { id: "r1", date: "2099-11-24", amount: 100, currency: "USD" },
      { id: "r2", date: "2099-11-25", amount: 100, currency: "USD" },
      { id: "r3", date: "2099-10-01", amount: 100, currency: "USD" },
    ],
    bank,
    4,
    1,
  );
  assert.deepEqual(m.map((x) => [x.paymentId, !!x.bank]), [["r1", true], ["r2", false]]);
  const issues = bankRechargeIssues(
    [{ id: "r2", date: "2099-11-25", usd: 100, eur: 90 }],
    m.map((x) => ({ paymentId: x.paymentId, found: !!x.bank })),
  );
  assert.equal(issues.length, 1);
  assert.match(issues[0].message, /recarga de 100 USD/);
});

test("extrato com data e hora, moeda estrangeira à parte e estado: falhados e recusados não contam", () => {
  const csv = `Id,Date (UTC),Description,Amount,Foreign Amount,Foreign Currency,Type,Status
"x1",2099-12-20 08:48:07PM,"ACH Withdrawal to Payee",-12.5,,,"withdraw",settled
"x2",2099-12-20 05:26:03PM,"Card",-50,50,"USD","card_decline",declined
"x3",2099-11-13 01:38:21PM,"ACH Withdrawal to Payee",-575,,,"withdraw",failed`;
  const l = parseBankStatement(csv);
  assert.ok(l);
  assert.deepEqual(l, [{ date: "2099-12-20", amount: -12.5, currency: "USD", description: "ACH Withdrawal to Payee" }]);
});
