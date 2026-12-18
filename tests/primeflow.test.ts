import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { PrimeFlowError, balanceReport, fetchParts, ordersReport, partLine, request, threadsReport, toPart, type PfCall } from "../src/lib/primeflow/core.ts";

const wait = async () => {};
/** Forma real da conta de demonstração da PrimeFlow (valores numéricos chegam como texto). */
function row(over: Record<string, unknown> = {}, item: Record<string, unknown> = {}) {
  return {
    id: "336517",
    order_number: "DEMO-532-1003",
    shopify_order_number: "1003",
    status: "Processing",
    order_payment_status: "1",
    total_quote_price: "8.00",
    local_tracking_number: null,
    last_shipping_update: "",
    last_logistics_update_date: null,
    line_item: { app_order_detail_number: null, quantity: "3", product_title: "LED Desk Lamp ", product_variant_title: "Small / Black", quote_price: "8.00", refunded_amount: "0.00", supplier_note: null, ...item },
    fulfillments: { tracking_number: null },
    tracking: { airway_bill_number: "" },
    store: { name: "RivaSylt" },
    shipping_address: { name: "Ana Rossi", address1: "Via Roma 1", zip: "00100", city: "Roma", country_code: "IT" },
    admin_supplier: { id: 1, name: "August winwin" },
    created_date: "2026-12-10",
    ...over,
  };
}

describe("partes da encomenda", () => {
  it("lê a forma real da API", () => {
    const p = toPart(row());
    assert.deepEqual([p.number, p.paid, p.quote, p.quantity, p.tracking], ["DEMO-532-1003", true, 8, 3, ""]);
    assert.match(partLine(p, true), /paga por nós · 8,00 € · 3x LED Desk Lamp \/ Small \/ Black · sem rastreio .* Via Roma 1, 00100, Roma, IT/);
  });
  it("uma encomenda por pagar diz-se sem ambiguidade", () => {
    assert.match(partLine(toPart(row({ order_payment_status: "0" })), false), /POR PAGAR por nós/);
  });
  it("não rebenta com campos vazios", () => {
    assert.doesNotThrow(() => partLine(toPart({}), true));
  });
});

describe("lista", () => {
  const pages = (n: number): PfCall => async (_p, b) => ({
    status: 200,
    body: { success: true, data: { orders_data: [row({ order_number: `P${b.page}`, order_payment_status: "0" })], total: String(n), pageCount: n, currentPage: b.page } },
  });
  it("junta as páginas e soma o que falta pagar", async () => {
    const r = await fetchParts(pages(3), {}, wait);
    assert.deepEqual([r.parts.map((p) => p.number), r.complete], [["P1", "P2", "P3"], true]);
    assert.match(ordersReport(r.parts, r.total, r.complete, 10), /Por pagar por nós, com preço: 3, 24,00 €/);
  });
  it("avisa quando não leu tudo", async () => {
    const r = await fetchParts(pages(50), {}, wait);
    assert.equal(r.complete, false);
    assert.match(ordersReport(r.parts, r.total, r.complete, 10), /lista incompleta/);
  });
});

describe("pedidos", () => {
  const seq = (...rs: Array<[number, Record<string, unknown> | null]>) => {
    let i = 0;
    const call: PfCall = async () => ({ status: rs[i][0], body: rs[i++][1] });
    return { call, count: () => i };
  };
  it("repete uma vez quando está ocupada", async () => {
    const s = seq([429, { retry_after_seconds: 1 }], [200, { success: true, data: { balance: 494.6 } }]);
    assert.match(balanceReport(await request(s.call, "x", {}, wait)), /494,60 €/);
    const t = seq([503, null], [503, null]);
    await assert.rejects(request(t.call, "x", {}, wait), PrimeFlowError);
    assert.equal(t.count(), 2);
  });
  it("404 é lista vazia; 401 diz que é a chave", async () => {
    assert.equal(threadsReport(await request(seq([404, { success: false }]).call, "x", {}, wait), "disputes"), "Nenhuma disputa nesse estado.");
    await assert.rejects(request(seq([401, { success: false }]).call, "x", {}, wait), /chave/);
  });
});
