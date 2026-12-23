import { test } from "node:test";
import assert from "node:assert/strict";
import { extraInvoiceLines, findReships, type WatchedPart } from "../src/lib/reship-watch.ts";
import { invoiceFindings, reshipFindings } from "../src/lib/failure-checks-core.ts";

const part = (o: Partial<WatchedPart>): WatchedPart => ({
  number: "9001-A-1", store: "loja", shopifyNumber: "#9001", status: "Fulfilled", paid: true, quote: 20, refunded: 0, item: "Casaco / L",
  created: "2026-11-01 08:00:00", paidOn: "2026-11-02 09:00:00", shippedOn: "2026-11-05 10:00:00", ...o,
});

test("avisa quando o mesmo artigo volta a aparecer depois de enviado", () => {
  const again = part({ number: "9001-A-2", status: "Processing", paidOn: "2026-12-20 09:00:00", shippedOn: "" });
  assert.deepEqual(findReships([part({}), again]).map((r) => [r.number, r.amount, r.paid]), [["9001-A-2", 20, true]]);
  const unpaid = part({ number: "9001-C-1", status: "Unpaid", paid: false, paidOn: "", created: "2026-12-20 09:00:00", shippedOn: "" });
  assert.deepEqual(findReships([part({}), unpaid]).map((r) => r.paid), [false]);
  assert.equal(findReships([part({ status: "Resend" })]).length, 1);
});

test("não avisa das partes normais, canceladas nem de outra encomenda", () => {
  assert.deepEqual(findReships([part({}), part({ number: "9001-B-1", item: "Camisa / M", paidOn: "2026-11-20 09:00:00", shippedOn: "" })]), []);
  assert.deepEqual(findReships([part({}), part({ number: "9001-B-1", paidOn: "2026-11-03 09:00:00" })]), []);
  assert.deepEqual(findReships([part({}), part({ number: "9001-A-2", status: "Cancelled", paidOn: "2026-12-20 09:00:00", shippedOn: "" })]), []);
  assert.deepEqual(findReships([part({}), part({ number: "9002-A-1", shopifyNumber: "#9002", paidOn: "2026-12-20 09:00:00", shippedOn: "" })]), []);
});

test("um reenvio que passa a pago volta a avisar, mesmo que o anterior tenha sido posto de lado", () => {
  const r = { store: "loja", order: "9001", number: "9001-A-2", amount: 20, paid: false, at: "2026-12-20" };
  const [a] = reshipFindings(r);
  const [b] = reshipFindings({ ...r, paid: true });
  assert.notEqual(a.key, b.key);
  assert.match(b.ref, /#9001-A-2 \(paga por nós, 20,00 €\)/);
});

test("faturas: só o que não é o imposto normal", () => {
  assert.deepEqual(extraInvoiceLines({ label: "EU Customs Duty", amount: 50 }), []);
  assert.deepEqual(extraInvoiceLines({ label: "REDELIVERY FEE + EU Customs Duty + Total Amount Due", amount: 57.5 }), ["REDELIVERY FEE"]);
  assert.deepEqual(extraInvoiceLines({ label: "Total Amount Due", amount: 16 }), ["Total Amount Due"]);
  assert.deepEqual(extraInvoiceLines({ label: "REDELIVERY FEE", amount: 0 }), []);
  const f = { id: "f", number: "F1", label: "REDELIVERY FEE + EU Customs Duty", amount: 57.5 };
  const now = new Date("2026-12-23T12:00:00Z");
  assert.equal(invoiceFindings({ ...f, issueDate: new Date("2026-12-21") }, now).length, 1);
  assert.equal(invoiceFindings({ ...f, issueDate: new Date("2026-10-21") }, now).length, 0);
});
