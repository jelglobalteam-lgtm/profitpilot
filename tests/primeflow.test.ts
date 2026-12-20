import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PrimeFlowError,
  addressErrorParts,
  addressMismatches,
  addressPlanReport,
  balanceReport,
  bypassReport,
  fetchParts,
  ordersReport,
  partLine,
  planAddress,
  request,
  send,
  threadsReport,
  toPart,
  type PfCall,
} from "../src/lib/primeflow/core.ts";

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

describe("morada de envio", () => {
  const addr = { name: "Ana Rossi", first_name: "Ana", last_name: "Rossi", email: "ana@example.com", address1: "Via Roma 1", zip: "00100", city: "Roma", country: "Italy", country_code: "IT" };
  const part = (over: Record<string, unknown> = {}, num = "1003-A") => toPart(row({ id: "500", status: "Address error", shipping_address: addr, ...over }, { app_order_detail_number: num }));

  it("lê o id interno e a morada campo a campo", () => {
    const p = part();
    assert.equal(p.id, 500);
    assert.deepEqual([p.shipping.first_name, p.shipping.address1, p.shipping.country_name, p.shipping.email], ["Ana", "Via Roma 1", "Italy", "ana@example.com"]);
  });

  it("junta só os campos dados à morada atual e mostra antes e depois", () => {
    const plan = planAddress([part()], { address1: "Via Roma 10", address2: "" });
    assert.equal(plan.writes.length, 1);
    assert.deepEqual(plan.writes[0].body, {
      order_id: 500, first_name: "Ana", last_name: "Rossi", email: "ana@example.com", phone: "", company: "",
      address1: "Via Roma 10", address2: "", city: "Roma", zip: "00100", province: "", province_code: "", country_name: "Italy",
    });
    const text = addressPlanReport(plan, false);
    assert.match(text, /PRÉ-VISUALIZAÇÃO/);
    assert.match(text, /antes: Ana Rossi, Via Roma 1, 00100/);
    assert.match(text, /depois: Ana Rossi, Via Roma 10, 00100/);
  });

  it("'-' limpa um campo opcional", () => {
    const plan = planAddress([part({ shipping_address: { ...addr, address2: "Scala B" } })], { address2: "-" });
    assert.equal(plan.writes[0].body.address2, "");
  });

  it("nunca muda partes já enviadas nem canceladas", () => {
    const plan = planAddress(
      [part({ id: "1" }, "1003-A"), part({ id: "2", status: "In transit" }, "1003-B"), part({ id: "3", tracking: { airway_bill_number: "X1" } }, "1003-C"), part({ id: "4", status: "Cancelled" }, "1003-D")],
      { zip: "00199" },
    );
    assert.deepEqual(plan.writes.map((w) => w.part.number), ["1003-A"]);
    assert.deepEqual(plan.skipped.map((s) => s.reason), ["estado In transit", "já tem rastreio", "estado Cancelled"]);
  });

  it("escolhe uma parte e explica quando ela não existe", () => {
    const parts = [part({ id: "1" }, "1003-A"), part({ id: "2" }, "1003-B")];
    assert.deepEqual(planAddress(parts, { zip: "00199" }, "#1003-b").writes.map((w) => w.part.id), [2]);
    assert.match(planAddress(parts, { zip: "00199" }, "1003-C").error, /há 1003-A, 1003-B/);
  });

  it("recusa sem campos, sem obrigatórios ou sem mudança", () => {
    assert.match(planAddress([part()], {}).error, /pelo menos um campo/);
    assert.match(planAddress([], { zip: "1" }).error, /não está na PrimeFlow/);
    assert.match(planAddress([part()], { email: "-" }).skipped[0].reason, /obrigatórios: email/);
    const same = planAddress([part()], { city: "Roma" });
    assert.equal(same.writes.length, 0);
    assert.match(addressPlanReport(same, false), /Nada a gravar[\s\S]*a morada já é esta/);
  });

  it("confere a leitura depois de gravar", () => {
    const plan = planAddress([part()], { address1: "Via Roma 10" });
    assert.deepEqual(addressMismatches(plan, [part({ shipping_address: { ...addr, address1: "via roma 10" } })]), []);
    assert.match(addressMismatches(plan, [part()])[0], /outro valor em address1/);
    assert.match(addressMismatches(plan, [])[0], /não voltou a aparecer/);
  });

  it("numa escrita, 404 e 403 são erros com o motivo", async () => {
    const one = (status: number): PfCall => async () => ({ status, body: { success: false } });
    await assert.rejects(send(one(404), "update-address", {}, wait), PrimeFlowError);
    await assert.rejects(send(one(403), "update-address", {}, wait), /só tem leitura/);
    assert.deepEqual(await send(async () => ({ status: 200, body: { success: true, data: "ok" } }), "update-address", {}, wait), { success: true, data: "ok" });
  });

  it("morada confirmada: só partes em erro de morada, e lê as duas formas de resposta", () => {
    const parts = [part({ id: "7" }, "1003-A"), part({ id: "8", status: "Processing" }, "1003-B")];
    assert.deepEqual(addressErrorParts(parts).map((p) => p.id), [7]);
    assert.match(bypassReport({ success: true, data: { ids: [7], error: [{ message: "order not found", ids: [9] }] } }, parts), /confirmada na PrimeFlow: 1003-A\.\norder not found: id 9/);
    assert.match(bypassReport({ ids: [], error: { "orders without address errors": { ids: [8] } } }, parts), /não confirmou nenhuma[\s\S]*without address errors: 1003-B/);
  });
});
