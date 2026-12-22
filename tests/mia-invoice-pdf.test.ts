import { test } from "node:test";
import assert from "node:assert/strict";
import { ledgerShortfall, parseMiaInvoicePdf, parseMiaLedgerLine } from "../src/lib/mia-invoice-pdf.ts";

// Textos de exemplo com o mesmo formato das faturas reais, com números inventados.
const pdf = (summary: string, extra = "") =>
  [
    "WIN-WIN FULFILLMENT",
    "Fulfillment & Procurement Service Invoice",
    `Issued by Invoice No WWLLY20990105A02 -TPB${extra}`,
    "Business Type Fulfillment Service Provider Invoice Date 2099-01-05",
    "Contact Email Client Name",
    "Currency EUR Store Name ab12cd-34",
    "Supporting Schedule Settlement List Prepared By X",
    "Orders range #2010-B - #2031-A Orders quantity 4",
    "INVOICE SUMMARY",
    "Description Amount",
    summary,
    "Note: This invoice summarizes sourcing and logistics arrangements made for your orders.",
  ].join("\n");

test("fatura simples: número sem espaços, loja, intervalo, quantidade e valor", () => {
  const f = parseMiaInvoicePdf(pdf("EU Customs Duty € 20"));
  assert.ok(f);
  assert.equal(f.number, "WWLLY20990105A02-TPB");
  assert.equal(f.issueDate, "2099-01-05");
  assert.equal(f.storeName, "ab12cd-34");
  assert.equal(f.rangeText, "#2010-B - #2031-A");
  assert.deepEqual([f.orderFrom, f.orderTo, f.quantity], [2010, 2031, 4]);
  assert.equal(f.label, "EU Customs Duty");
  assert.equal(f.amount, 20);
  assert.deepEqual(f.credits, []);
  assert.equal(f.arithmeticGap, null);
});

test("fatura com créditos na própria conta e conta errada", () => {
  const ok = parseMiaInvoicePdf(pdf("EU Customs Duty €20-1.50-2.25=16.25"));
  assert.ok(ok);
  assert.equal(ok.amount, 16.25);
  assert.equal(ok.gross, 20);
  assert.deepEqual(ok.credits, [1.5, 2.25]);
  assert.equal(ok.arithmeticGap, null);
  const bad = parseMiaInvoicePdf(pdf("EU Customs Duty €20-1.50=19.50"));
  assert.equal(bad?.arithmeticGap, 1);
});

test("descrição diferente do habitual fica registada; texto que não é fatura dá null", () => {
  assert.equal(parseMiaInvoicePdf(pdf("Total Amount Due € 9.99"))?.label, "Total Amount Due");
  const multi = parseMiaInvoicePdf(pdf("Product Sourcing Cost €10.00\nNet Fulfillment Service Fee €5.50\nEU Customs Duty €6\nTotal Amount Due €21.50"));
  assert.equal(multi?.amount, 21.5);
  assert.match(multi?.label ?? "", /Product Sourcing Cost .*Total Amount Due/);
  assert.equal(parseMiaInvoicePdf("Transfer confirmation 12,00 EUR"), null);
});

test("saldo da Mia: recargas em dólares, recarga repetida e conta refeita", () => {
  const a = parseMiaLedgerLine("All left ：3.10+150.00-100=€53.10");
  assert.deepEqual([a?.stated, a?.computed], [53.1, 53.1]);
  assert.equal(ledgerShortfall(a!), 0);
  const b = parseMiaLedgerLine("100＄=90.50€\nAll left ：90.50-20.00=€70.50");
  assert.deepEqual(b?.deposits, [{ usd: 100, eur: 90.5, times: 1 }]);
  const c = parseMiaLedgerLine("200＄*2=180.00€  *2\nAll left :180*2+1-30=€331");
  assert.deepEqual(c?.deposits, [{ usd: 200, eur: 180, times: 2 }]);
  assert.equal(c?.computed, 331);
});

test("saldo da Mia abaixo da conta certa é diferença contra nós", () => {
  const l = parseMiaLedgerLine("All left ：50-3-3-6= *€-14.8*");
  assert.equal(l?.computed, 38);
  assert.equal(l?.stated, -14.8);
  assert.equal(ledgerShortfall(l!), 52.8);
  const neg = parseMiaLedgerLine("All left ：10-20= *€-10.32*");
  assert.equal(ledgerShortfall(neg!), 0.32);
  assert.equal(parseMiaLedgerLine("Thank you"), null);
});

test("legenda com a recarga e o saldo por preencher: lê-se a recarga, sem inventar saldo", () => {
  const l = parseMiaLedgerLine("100＄=90.50€\nAll left :");
  assert.deepEqual(l, { deposits: [{ usd: 100, eur: 90.5, times: 1 }], expr: null, stated: null, computed: null });
});
