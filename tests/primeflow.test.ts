import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import {
  PrimeFlowError,
  addressErrorParts,
  addressMismatches,
  addressPlanReport,
  balanceReport,
  topupsReport,
  bypassOrderIds,
  bypassReport,
  fetchParts,
  ordersReport,
  partLine,
  perProductReport,
  planAddress,
  planSpecialRequest,
  quoteHistoryReport,
  request,
  send,
  specialRequestsReport,
  toPart,
  withReadFallback,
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
    const protection = partLine(toPart({ status: "Not quoted", order_payment_status: "0", line_item: { app_order_detail_number: "1001-A-1", quantity: "1", product_title: "Protezione Spedizione", product_variant_title: "Default" } }), false);
    assert.match(protection, /Not quoted · serviço da loja: não se cota, não se paga nem se envia · 1x/);
    assert.doesNotMatch(protection, /POR PAGAR|sem preço/);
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
    assert.deepEqual(await request(seq([404, { success: false }]).call, "x", {}, wait), {});
    assert.equal(specialRequestsReport([]), "Nenhuma solicitação especial nesse estado.");
    await assert.rejects(request(seq([401, { success: false }]).call, "x", {}, wait), /chave/);
  });
});

describe("morada de envio", () => {
  const addr = { name: "Ana Rossi", first_name: "Ana", last_name: "Rossi", email: "ana@example.com", address1: "Via Roma 1", zip: "00100", city: "Roma", country: "Italy", country_code: "IT" };
  const part = (over: Record<string, unknown> = {}, num = "1003-A") =>
    toPart(row({ id: "500", order_group_id: "40", status: "Address error", shipping_address: addr, ...over }, { app_order_detail_number: num }));

  it("lê o id da linha, o id da encomenda e a morada campo a campo", () => {
    const p = part();
    assert.deepEqual([p.id, p.orderId], [500, 40]);
    assert.deepEqual([p.shipping.first_name, p.shipping.address1, p.shipping.country_name, p.shipping.email], ["Ana", "Via Roma 1", "Italy", "ana@example.com"]);
  });

  it("junta só os campos dados à morada atual e mostra antes e depois", () => {
    const plan = planAddress([part()], { address1: "Via Roma 10", address2: "" });
    assert.equal(plan.writes.length, 1);
    assert.deepEqual(plan.writes[0].body, {
      order_id: 40, first_name: "Ana", last_name: "Rossi", email: "ana@example.com", phone: "", company: "",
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

  it("manda o id da encomenda (order_group_id), nunca o da linha, e um só pedido por encomenda", () => {
    const plan = planAddress([part({ id: "1", order_group_id: "40" }, "1003-A"), part({ id: "2", order_group_id: "40" }, "1003-B"), part({ id: "3", order_group_id: "41" }, "1003-C")], { zip: "00199" });
    assert.deepEqual(plan.writes.map((w) => [w.body.order_id, w.parts.map((p) => p.number)]), [[40, ["1003-A", "1003-B"]], [41, ["1003-C"]]]);
    assert.match(addressPlanReport(plan, false), /1003-A \(Address error\), 1003-B \(Address error\): a gravar/);
  });

  it("sem order_group_id não grava", () => {
    const plan = planAddress([part({ order_group_id: undefined })], { zip: "00199" });
    assert.equal(plan.writes.length, 0);
    assert.match(plan.skipped[0].reason, /order_group_id/);
  });

  it("telefone só com dígitos", () => {
    assert.equal(planAddress([part()], { phone: "+39 333 123-4567" }).writes[0].body.phone, "393331234567");
    assert.equal(planAddress([part({ shipping_address: { ...addr, phone: "+39 333 1234567" } })], { zip: "00199" }).writes[0].body.phone, "393331234567");
    assert.equal(planAddress([part({ shipping_address: { ...addr, phone: "393331234567" } })], { phone: "+39 333 1234567" }).writes.length, 0);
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
    const parts = [part({ id: "7", order_group_id: "70" }, "1003-A"), part({ id: "8", order_group_id: "70" }, "1003-B"), part({ id: "9", order_group_id: "71", status: "Processing" }, "1003-C")];
    const errs = addressErrorParts(parts);
    assert.deepEqual(errs.map((p) => p.id), [7, 8]);
    assert.deepEqual(bypassOrderIds(errs), [70]);
    assert.match(bypassReport({ success: true, data: { ids: [70], error: [{ message: "order not found", ids: [99] }] } }, parts), /confirmada na PrimeFlow: 1003-A e 1003-B\.\norder not found: id 99/);
    assert.match(bypassReport({ ids: [], error: { "orders without address errors": { ids: [71] } } }, parts), /não confirmou nenhuma[\s\S]*without address errors: 1003-C/);
  });
});

describe("pedidos especiais", () => {
  const parts = [
    toPart(row({ id: "11", mapped_order_ids: ["11", "12"] }, { app_order_detail_number: "1003-A" })),
    toPart(row({ id: "13" }, { app_order_detail_number: "1003-B" })),
  ];
  it("junta as ligações de todas as partes, ou só da parte pedida", () => {
    assert.deepEqual(planSpecialRequest(parts, "prova_entrega", "Please send proof of delivery.").body, {
      mapping_ids: [11, 12, 13], special_request_category: 2, description: "Please send proof of delivery.",
    });
    assert.deepEqual(planSpecialRequest(parts, "rastreio_local", "Local tracking please.", "1003-b").body?.mapping_ids, [13]);
  });
  it("a proteção de envio não vai no pedido ao fornecedor nem recebe a morada nova", () => {
    const made = (id: string, letter: string, title: string, over = {}) =>
      toPart({ ...row({ id, order_group_id: "40", ...over }, { app_order_detail_number: `1003-${letter}`, product_title: title }), mapping_ids: [Number(id)] });
    const protection = made("1", "A", "Protezione Spedizione", { status: "Not quoted", order_payment_status: "0" });
    const coat = made("2", "B", "Casaco de teste", { status: "Shipped", tracking: { airway_bill_number: "X1" } });
    const r = planSpecialRequest([protection, coat], "outro", "Please check this order.");
    assert.deepEqual(r.chosen.map((p) => p.number), ["1003-B"]);
    // O casaco já seguiu: não há morada a gravar, mesmo com a proteção parada.
    const plan = planAddress([protection, coat], { zip: "00199" });
    assert.deepEqual([plan.writes.length, plan.skipped.map((x) => x.part.number)], [0, ["1003-B"]]);
  });
  it("recusa categoria, descrição curta e parte inexistente", () => {
    assert.match(planSpecialRequest(parts, "reembolso", "Please refund this.").error, /Categoria inválida/);
    assert.match(planSpecialRequest(parts, "outro", "hi").error, /descrição/);
    assert.match(planSpecialRequest(parts, "outro", "Please check this order.", "1003-C").error, /há 1003-A, 1003-B/);
    assert.match(planSpecialRequest([], "outro", "Please check this order.").error, /não está na PrimeFlow/);
  });
});

describe("cotações", () => {
  const bid = (country: string, price: string) => ({ country_name: country, unit_1_price: price });
  const history = {
    quotation_requests: [
      {
        product_id: "575", product_name: "Casaco Demo", store_name: "Loja Demo", round: "2", is_approved: 1, approved_quotation_id: "900", quotation_count: 2,
        quotations: [
          { quotation_id: "900", supplier_name: "Fornecedor A", supplier_level: "Gold", fee_per_order: "0.50", bids: [bid("Italy", "10.00"), bid("Italy", "12.00")] },
          { quotation_id: "901", supplier_name: "Fornecedor B", bids: [bid("Italy", "9.00"), bid("Germany", "9.50")] },
        ],
      },
    ],
  };
  it("mostra a aceite, os fornecedores e o preço por país", () => {
    const t = quoteHistoryReport(history);
    assert.match(t, /\[produto 575\] Casaco Demo · Loja Demo · ronda 2 · aceite · aceite a cotação 900/);
    assert.match(t, /\[cotação 900\] ACEITE Fornecedor A · nível Gold · taxa 0,50 €\/encomenda · preço\/unid\.: Italy 10,00 € a 12,00 €/);
    assert.match(t, /\[cotação 901\] Fornecedor B · preço\/unid\.: Italy 9,00 €, Germany 9,50 €/);
    assert.equal(quoteHistoryReport({}), "Sem cotações para esses produtos.");
  });
  it("o conector não aceita cotações: nem ferramenta na lista, nem pedido à PrimeFlow", () => {
    const source = readFileSync(new URL("../src/lib/primeflow/index.ts", import.meta.url), "utf8");
    assert.doesNotMatch(source, /accept-quotation/);
    assert.doesNotMatch(source, /name: "primeflow_quote_accept"/);
    assert.match(source, /case "primeflow_quote_accept":\s+return fail\(/);
  });
  it("lê o resultado por produto, também no 409", async () => {
    const body = { success: false, status_code: 409, data: [{ product_id: 575, success: false, message: "Product is already in bidding" }] };
    const r = await send(async () => ({ status: 409, body }), "request-quotation", {}, wait);
    assert.equal(perProductReport(r, "ok"), "produto 575: NÃO feito (Product is already in bidding)");
    assert.equal(perProductReport({ success: true, data: [{ product_id: 1, success: true, message: "Quotation requested successfully" }] }, "ok"), "produto 1: feito (Quotation requested successfully)");
  });
});

it("carregamentos: total por estado, saldo e uma linha por carregamento", () => {
  const out = topupsReport([
    {
      balance_summary: { balance: 12.5 },
      topups: [
        { id: 1, amount: "100.00", currency: "EUR", status: "approved", payment_method: "Manual payment", reference: "", description: "transfer", submitted_at: "2099-01-02 10:00:00", status_changed_at: "2099-01-02 12:00:00" },
        { id: 2, amount: "50.00", currency: "EUR", status: "pending", payment_method: "", reference: "R1", description: "", submitted_at: "2099-01-03 10:00:00", status_changed_at: "2099-01-03 10:00:00" },
      ],
    },
  ]);
  const lines = out.split("\n");
  assert.match(lines[0], /2 carregamento\(s\): approved 1 \(100,00 €\), pending 1 \(50,00 €\)\. Saldo disponível: 12,50 €\./);
  assert.match(lines[1], /2099-01-02 10:00:00 · 100,00 € · approved · mudou 2099-01-02 12:00:00 · Manual payment · nota: transfer · \[id 1\]/);
  assert.match(lines[2], /50,00 € · pending · ref\. R1 · \[id 2\]/);
  assert.match(topupsReport([{ balance_summary: { balance: 0 }, topups: [] }]), /Nenhum carregamento/);
});

describe("chave de leitura recusada", () => {
  const refused: PfCall = async () => ({ status: 401, body: { success: false, message: "Mismatch API token." } });
  const good: PfCall = async () => ({ status: 200, body: { success: true, data: { balance: 1 } } });
  const setup = (primary: PfCall | null, spare: PfCall | null) => {
    const n = { primary: 0, spare: 0, notes: 0 };
    const call = withReadFallback(
      primary && ((p, b) => (n.primary++, primary(p, b))),
      async () => spare && ((p, b) => (n.spare++, spare(p, b))),
      () => n.notes++,
    );
    return { n, call };
  };

  it("lê com a de edição e não volta a tentar a recusada", async () => {
    const { n, call } = setup(refused, good);
    assert.deepEqual(await request(call, "get-client-balance", {}, wait), { balance: 1 });
    await request(call, "get-products", {}, wait);
    assert.deepEqual([n.primary, n.spare], [1, 2]);
    assert.ok(n.notes > 0);
  });
  it("com a de leitura boa, a de edição nunca é usada", async () => {
    const { n, call } = setup(good, good);
    await request(call, "get-client-balance", {}, wait);
    assert.deepEqual(n, { primary: 1, spare: 0, notes: 0 });
  });
  it("sem a de leitura no cofre, usa a de edição", async () => {
    const { call } = setup(null, good);
    assert.deepEqual(await request(call, "get-client-balance", {}, wait), { balance: 1 });
  });
  it("outros erros não mudam de chave", async () => {
    const { n, call } = setup(async () => ({ status: 500, body: null }), good);
    await assert.rejects(request(call, "get-client-balance", {}, wait), /respondeu 500/);
    assert.equal(n.spare, 0);
  });
  it("as duas recusadas: erro com a resposta da PrimeFlow, sem aviso de contingência", async () => {
    const { n, call } = setup(refused, refused);
    await assert.rejects(request(call, "get-client-balance", {}, wait), /recusou a chave.*Mismatch API token/);
    assert.equal(n.notes, 0);
    await assert.rejects(request(setup(null, null).call, "get-client-balance", {}, wait), /falta a chave de leitura/);
  });
  it("nunca deixa passar uma escrita", async () => {
    for (const path of ["accept-quotation", "update-address", "create-special-request", "request-quotation", "cancel-order", "get-x/../accept-quotation"]) {
      const { n, call } = setup(refused, good);
      await assert.rejects(send(call, path, {}, wait), /não é uma leitura/);
      assert.deepEqual([n.primary, n.spare], [0, 0]);
    }
  });
});
