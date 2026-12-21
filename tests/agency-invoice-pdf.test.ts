import { test } from "node:test";
import assert from "node:assert/strict";
import { parseAgencyInvoicePdf, parsePeriod } from "../src/lib/agency-invoice-pdf.ts";
import { checkInvoices, type InvoiceView } from "../src/lib/cs-invoices.ts";

// Textos inventados, só com o formato dos dois modelos de PDF da agência.
const OLD = `INVOICE
NUMBER: #INF-2099-101
DATE: July 16, 2099
DUE: Within 1 day
Billing Period: 2099-07-09 - 2099-07-15
1 store · Management fee 10% of ad spend U S D
F E E D U E ( 1 0 % )
Loja Um
Google Ads · 1112223334
2099-07-09 -
2099-07-15
$1,000.00 $100.00
Loja Dois
Google Ads · 5556667778
2099-07-09 -
2099-07-15
$20.04 $2.00
Ad Spend Total (ref.) $1,020.04
TOTAL DUE — MANAGEMENT FEE $102.00`;

const OLD_ONE_LINE = `NUMBER: #INF-2099-7
DATE: June 18, 2099
DUE: Within 1 day
Billing Period: 2099-06-11 - 2099-06-17
SERVICE DESCRIPTION PERIOD AD SPEND (REF.) FEE DUE (10%)
Loja Um
Google Ads · 1112223334 2099-06-11 - 2099-06-17 $500.00 $50.00
Ad Spend Total (ref.) $500.00
TOTAL DUE — MANAGEMENT FEE $50.00`;

const NEW = `Invoice
INF-C-2099-012
Issue date Dec 3, 2099
Due date Dec 4, 2099
Billing period Nov 26 – Dec 2, 2099
Currency USD
G O O G L E A D S M A N AG E M E N T A D S P E N D F E E ( 1 0 % )
Loja Um
Google Ads 111-222-3334 · Nov 26 – Dec 2, 2099
$2,000.00 $200.00
Loja Dois
Google Ads 555-666-7778 · Nov 26 – Dec 2, 2099
$10.00 $1.00
Ad spend (reference) $2,010.00
Management fee (10%) $201.00
Amount due $201.00`;

test("lê o modelo antigo: número, datas, prazo e linhas com conta e período", () => {
  const f = parseAgencyInvoicePdf(OLD);
  assert.ok(f);
  assert.equal(f.number, "INF-2099-101");
  assert.equal(f.issueDate, "2099-07-16");
  assert.equal(f.dueDate, "2099-07-17");
  assert.deepEqual([f.periodFrom, f.periodTo], ["2099-07-09", "2099-07-15"]);
  assert.equal(f.amount, 102);
  assert.equal(f.currency, "USD");
  assert.equal(f.lines.length, 2);
  assert.deepEqual(f.lines[0], { label: "Loja Um · 2099-07-09 a 2099-07-15", spend: 1000, fee: 100, account: "1112223334", from: "2099-07-09", to: "2099-07-15" });
  assert.equal(f.lines[1].account, "5556667778");
});

test("lê a primeira versão, com gasto e comissão na mesma linha da conta", () => {
  const f = parseAgencyInvoicePdf(OLD_ONE_LINE);
  assert.ok(f);
  assert.equal(f.lines.length, 1);
  assert.deepEqual([f.lines[0].account, f.lines[0].from, f.lines[0].to, f.lines[0].spend, f.lines[0].fee], ["1112223334", "2099-06-11", "2099-06-17", 500, 50]);
});

test("lê o modelo novo, com período que muda de mês", () => {
  const f = parseAgencyInvoicePdf(NEW);
  assert.ok(f);
  assert.equal(f.number, "INF-C-2099-012");
  assert.equal(f.dueDate, "2099-12-04");
  assert.deepEqual([f.periodFrom, f.periodTo], ["2099-11-26", "2099-12-02"]);
  assert.equal(f.amount, 201);
  assert.deepEqual(f.lines.map((l) => [l.account, l.from, l.to, l.spend, l.fee]), [
    ["1112223334", "2099-11-26", "2099-12-02", 2000, 200],
    ["5556667778", "2099-11-26", "2099-12-02", 10, 1],
  ]);
});

test("períodos: mesmo mês, meses diferentes e mudança de ano", () => {
  assert.deepEqual(parsePeriod("Nov 5 – 11, 2099"), { from: "2099-11-05", to: "2099-11-11" });
  assert.deepEqual(parsePeriod("Dec 31 – Jan 6, 2100"), { from: "2099-12-31", to: "2100-01-06" });
  assert.deepEqual(parsePeriod("2099-10-08 ’ 2099-11-04 · 4 weeks"), { from: "2099-10-08", to: "2099-11-04" });
});

test("texto que não é fatura da agência devolve null", () => {
  assert.equal(parseAgencyInvoicePdf("Invoice No ABC\nEU Customs Duty"), null);
});

const agency = (lines: InvoiceView["lines"], amount: number): InvoiceView => ({
  id: "g", kind: "agencia_google", number: "INF-2099-1", issueDate: "2099-01-10T00:00:00Z", dueDate: null, currency: "USD",
  amount, paid: true, quantity: null, orderFrom: null, orderTo: null, miaBalance: null, periodFrom: null, periodTo: null,
  lines, notes: "", appSpend: null,
});

test("linha faturada acima do gasto da mesma conta na app dá aviso; cêntimos de diferença não", () => {
  const over = agency([{ label: "Loja Um", spend: 1000, fee: 100, account: "1", from: "2099-01-01", to: "2099-01-07", appSpend: 900 }], 100);
  const issues = checkInvoices([over]).filter((i) => /nessa conta e período/.test(i.message));
  assert.equal(issues.length, 1);
  assert.match(issues[0].ask ?? "", /confirm the figures/);
  const cents = agency([{ label: "Loja Um", spend: 1000, fee: 100, account: "1", from: "2099-01-01", to: "2099-01-07", appSpend: 999.6 }], 100);
  assert.equal(checkInvoices([cents]).filter((i) => /nessa conta e período/.test(i.message)).length, 0);
});
