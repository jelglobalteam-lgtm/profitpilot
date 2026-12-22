import { test } from "node:test";
import assert from "node:assert/strict";
import { checkInvoices, ledgerIssues, miaAskStatus, type InvoiceView } from "../src/lib/cs-invoices.ts";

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

test("saldo pré-pago vem da última conta da Mia, com os erros contra nós somados", async () => {
  const { miaLedgerBalance, miaBalanceIssues } = await import("../src/lib/cs-invoices.ts");
  const b = miaLedgerBalance([
    { at: "2099-01-12T10:00:00Z", expr: "10-5-20", stated: -15, computed: -15 },
    { at: "2099-01-10T10:00:00Z", expr: "50-3-3-6", stated: 36.4, computed: 38 },
    { at: "2099-01-11T10:00:00Z", expr: "10-5", stated: 5.5, computed: 5 },
  ]);
  assert.equal(b?.stated, -15);
  assert.equal(b?.ourErrors, 1.6);
  assert.match(miaBalanceIssues(b)[0].message, /^O saldo pré-pago de impostos da Mia está negativo/);
  assert.equal(miaBalanceIssues({ ...b!, stated: 3 }).length, 0);
  assert.equal(miaLedgerBalance([]), null);
});

test("faturas de lojas fora da conferência entram mas não geram avisos; soma de faturas não gera aviso de saldo", async () => {
  const { MIA_STORES_NOT_CHECKED } = await import("../src/lib/cs-invoices.ts");
  const out = MIA_STORES_NOT_CHECKED[0];
  const a = inv({ id: "a", number: "F1", storeName: out, orderFrom: 1, orderTo: 1, quantity: 1, amount: 3, rangeText: "#1-A - #1-A" });
  const b = inv({ id: "b", number: "F2", storeName: out, issueDate: "2099-01-11T00:00:00Z", orderFrom: 1, orderTo: 1, quantity: 1, amount: 3, rangeText: "#1-A - #1-A" });
  assert.equal(checkInvoices([a, b]).length, 0);
  const big = inv({ id: "c", number: "F3", amount: 500, quantity: 100, miaBalance: 999 });
  assert.equal(checkInvoices([big]).filter((i) => /saldo/.test(i.message)).length, 0);
});

test("lacunas não contam em lojas com tarifa zero (fora da UE)", () => {
  const a = inv({ id: "a", number: "F1", storeName: "uk", amount: 0, orderFrom: 1, orderTo: 2 });
  const b = inv({ id: "b", number: "F2", storeName: "uk", amount: 0, issueDate: "2099-01-11T00:00:00Z", orderFrom: 5, orderTo: 6 });
  assert.equal(checkInvoices([a, b]).filter((i) => i.message.startsWith("Faltam faturas")).length, 0);
});

test("o ecrã só pede ao Emanuel dinheiro e os pedidos à Mia, juntos numa mensagem", async () => {
  const { invoiceActions, miaAskMessage } = await import("../src/lib/cs-invoices.ts");
  const a = invoiceActions([
    { invoiceId: "", level: "alto", message: "O saldo pré-pago de impostos da Mia está negativo (-5.00 €)." },
    { invoiceId: "", level: "alto", message: "erro 1", to: "Mia", ask: "Hi Mia, in the balance A the result should be 2." },
    { invoiceId: "x", level: "alto", message: "erro 2", to: "Mia", ask: "Hi Mia, invoice B charges twice." },
    { invoiceId: "y", level: "medio", message: "agência", to: "agência", ask: "Hi, please review." },
    { invoiceId: "", level: "alto", message: "Faltam faturas da Mia das encomendas #3." },
  ]);
  assert.equal(a.pay.length, 1);
  assert.equal(a.others.length, 2);
  assert.equal(a.miaAsks.length, 2);
  const m = miaAskMessage(a.miaAsks)!;
  assert.match(m.text, /^Hi Mia, could you please check the following points\?\n1\. In the balance A.*\n2\. Invoice B/);
  assert.match(m.textPt, /^Olá Mia, pode verificar estes pontos\?\n1\. erro 1\n2\. erro 2$/);
  assert.equal(miaAskMessage([]), null);
});

test("recarga enviada e não creditada vira pedido à Mia; destinatário aprendido, não escrito", async () => {
  const { rechargeBankCheck } = await import("../src/lib/cs-invoices.ts");
  const payee = "Transfer to P";
  const bank = [
    { date: "2099-01-01", amount: -100, currency: "USD", description: payee },
    { date: "2099-01-05", amount: -200, currency: "USD", description: payee },
    { date: "2099-01-05", amount: -200, currency: "USD", description: "Card payment" },
    { date: "2099-01-09", amount: -300, currency: "USD", description: payee },
    { date: "2099-01-09", amount: -50, currency: "USD", description: "Outra coisa" },
  ];
  const rec = [
    { id: "a", date: "2099-01-02", usd: 100, eur: 90 },
    { id: "b", date: "2099-01-06", usd: 200, eur: 180 },
  ];
  const r = rechargeBankCheck(rec, bank, Date.parse("2099-01-12T00:00:00Z"));
  assert.deepEqual(r.matches.map((m) => m.found), [true, true]);
  assert.equal(r.uncredited.length, 1);
  assert.match(r.uncredited[0].message, /300 USD/);
  assert.equal(r.uncredited[0].to, "Mia");
  // Enviada há menos de um dia: ainda é cedo para pedir.
  assert.equal(rechargeBankCheck(rec, bank, Date.parse("2099-01-09T20:00:00Z")).uncredited.length, 0);
});

test("miaAskStatus: frase curta do estado da conversa com a Mia", () => {
  assert.equal(miaAskStatus(null, []).state, "por_reportar");
  assert.equal(miaAskStatus({ status: "falhou" }, []).state, "por_reportar");
  assert.equal(miaAskStatus({ status: "por_aprovar" }, []).state, "por_aprovar");
  assert.equal(miaAskStatus({ status: "aprovada", approvedAt: "2026-01-05T10:00:00Z" }, []).state, "aprovada");
  const sent = { status: "enviada", sentAt: "2026-01-05T10:00:00Z" };
  const r1 = miaAskStatus(sent, [{ at: "2026-01-05T09:00:00Z", text: "antes" }]);
  assert.equal(r1.state, "reportado");
  assert.match(r1.text, /^Reportado à Mia a 05\/01, a aguardar resposta$/);
  const r2 = miaAskStatus(sent, [{ at: "2026-01-06T09:00:00Z", text: "  ok,   deducted  " }, { at: "2026-01-07T09:00:00Z", text: "later" }]);
  assert.equal(r2.state, "respondido");
  assert.equal(r2.reply, "ok, deducted");
  assert.match(r2.text, /Mia respondeu a 06\/01/);
});

test("saldo estimado: soma recargas e desconta faturas que entraram depois da última conta da Mia", async () => {
  const { estimateMiaBalance, miaBalanceIssues, miaLedgerBalance } = await import("../src/lib/cs-invoices.ts");
  const notes = [
    { at: "2099-01-10T03:00:00Z", expr: "100-20", stated: 80, computed: 80 },
    { at: "2099-01-10T06:00:00Z", expr: "80-90", stated: -10, computed: -10 },
  ];
  const before = [
    inv({ id: "0", number: "F0", issueDate: "2099-01-09T00:00:00Z", amount: 7 }),
    inv({ id: "1", number: "F1", issueDate: "2099-01-10T00:00:00Z", amount: 20 }),
    inv({ id: "2", number: "F2", issueDate: "2099-01-10T00:00:00Z", amount: 90 }),
    inv({ id: "r0", kind: "mia_recarga", number: "R0", issueDate: "2099-01-10T06:00:00Z", amount: 50 }),
  ];
  // Tudo o que há já está nas contas dela: vale o que ela escreveu.
  assert.equal(estimateMiaBalance(notes, before), null);
  assert.equal(estimateMiaBalance([], before), null);

  const after = [
    ...before,
    // Do mesmo dia, com um valor que ela ainda não descontou.
    inv({ id: "3", number: "F3", issueDate: "2099-01-10T00:00:00Z", amount: 15 }),
    // Outra loja: o saldo é um só.
    inv({ id: "4", number: "F4", issueDate: "2099-01-11T00:00:00Z", amount: 30, storeName: "loja-b" }),
    inv({ id: "5", number: "F5", issueDate: "2099-01-11T00:00:00Z", amount: 0 }),
    inv({ id: "r1", kind: "mia_recarga", number: "R1", issueDate: "2099-01-12T06:00:00Z", amount: 40 }),
  ];
  const e = estimateMiaBalance(notes, after);
  assert.equal(e?.value, -15);
  assert.deepEqual(e?.moves.map((m) => m.amount), [-15, -30, 40]);
  const b = miaLedgerBalance(notes);
  assert.match(miaBalanceIssues(b, e)[0].message, /^O saldo pré-pago de impostos da Mia está negativo \(-15\.00 €, estimativa/);
  // Uma recarga que cobre a dívida acaba com o aviso, mesmo com a última conta dela negativa.
  assert.equal(miaBalanceIssues(b, { value: 5, moves: [] }).length, 0);
});

test("fatura da agência vencida: por pagar só quando o extrato já cobre o prazo de pagamento", () => {
  const f = inv({ kind: "agencia_google", number: "INF-1", currency: "USD", issueDate: "2099-01-01T00:00:00Z", dueDate: "2099-01-02T00:00:00Z", paid: false, label: "" });
  const now = Date.parse("2099-01-20T10:00:00Z");
  const msg = (until: string | null) => checkInvoices([f], now, until).map((i) => i.message);
  assert.match(msg(null)[0], /à espera de confirmação do pagamento/);
  assert.match(msg("2099-01-14")[0], /à espera de confirmação do pagamento/);
  assert.match(msg("2099-01-15")[0], /venceu há 18 dia\(s\) e não está paga/);
  assert.equal(checkInvoices([{ ...f, paid: true }], now, null).length, 0);
});
