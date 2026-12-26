import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { asksShipTogether, planShipTogether, shipTogetherMessage } from "@/lib/mia-ship-together";
import { AUTO_SEND_DAILY_CAP, canAutoApprove, canWithdraw } from "@/lib/whatsapp-outbox-core";
import { toPart, type Part } from "@/lib/primeflow/core";

/** Parte inventada, na forma da API. */
const part = (number: string, over: { status?: string; paid?: boolean; quote?: string; tracking?: string; item?: string; refunded?: string; shipped?: string } = {}): Part =>
  toPart({
    status: over.status ?? "Processing",
    order_payment_status: over.paid === false ? "0" : "1",
    in_transit_date: over.shipped ?? "",
    line_item: { app_order_detail_number: number, quantity: "1", product_title: over.item ?? "Maglione", product_variant_title: "Nero / L", quote_price: over.quote ?? "0", refunded_amount: over.refunded ?? "0" },
    tracking: { airway_bill_number: over.tracking ?? "" },
  });
const info = { store: "rivasylt-it", storeLabel: "RivaSylt IT", number: "1001", complete: true };
const plan = (parts: Part[], over = {}) => planShipTogether({ ...info, ...over }, parts);

describe("planShipTogether", () => {
  it("a proteção de envio não é uma parte por juntar", () => {
    const protection = part("1001-A-1", { item: "Protezione Spedizione", status: "Not quoted", paid: false });
    const one = plan([protection, part("1001-B-1")]);
    assert.ok(!one.ok);
    assert.match(one.error, /não tem duas partes por enviar/);
    const two = plan([protection, part("1001-B-1"), part("1001-C-1")]);
    assert.ok(two.ok);
    assert.equal(two.order.key, "rivasylt-it#1001:B+C|");
  });
  it("uma parte paga com etiqueta e outra sem cotação: segurar e enviar juntas", () => {
    const r = plan([part("1001-A-1", { status: "Waiting for tracking update", tracking: "4PX0000000001CN" }), part("1001-B-1", { status: "Not quoted", paid: false })]);
    assert.ok(r.ok);
    assert.equal(
      r.order.en,
      "Order #1001 (RivaSylt IT), tracking 4PX0000000001CN. Part 1001-B is still waiting for the quotation and payment. " +
        "Please hold 1001-A and ship all parts together in one parcel once 1001-B is paid.",
    );
    assert.match(r.order.pt, /Segure 1001-A e envie .* quando 1001-B estiver paga\.$/);
    assert.equal(r.order.key, "rivasylt-it#1001:A|B");
  });
  it("todas pagas, uma só com etiqueta; a cancelada não conta", () => {
    const r = plan([part("1001-B-1", { status: "Waiting for tracking update", tracking: "4PX0000000001CN" }), part("1001-C-1"), part("1001-D-2", { status: "Cancelled", paid: false })]);
    assert.ok(r.ok);
    assert.match(r.order.en, /All parts are paid\. Please ship 1001-B and 1001-C together in one parcel under one tracking number\.$/);
    assert.equal(r.order.key, "rivasylt-it#1001:B+C|");
  });
  it("recusa quando não há nada para juntar ou já não vai a tempo", () => {
    const a = part("1001-A-1", { tracking: "4PX0000000001CN" });
    const no: [string, Part[]][] = [
      ["uma só parte", [a]],
      ["duas linhas da mesma parte", [a, part("1001-A-2")]],
      ["a outra cancelada", [a, part("1001-B-1", { status: "Cancelled" })]],
      ["uma já em trânsito", [a, part("1001-B-1", { status: "In transit" })]],
      ["uma já entregue", [a, part("1001-B-1", { status: "Fulfilled" })]],
      ["com data de saída", [a, part("1001-B-1", { shipped: "2026-12-20" })]],
      ["estado desconhecido", [a, part("1001-B-1", { status: "Something new" })]],
      ["nenhuma paga", [part("1001-A-1", { paid: false }), part("1001-B-1", { paid: false })]],
      ["mesmo rastreio", [a, part("1001-B-1", { tracking: "4PX0000000001CN" })]],
      ["com estorno", [a, part("1001-B-1", { refunded: "5" })]],
      ["partes de outra encomenda", [a, part("1002-B-1")]],
      ["não está na PrimeFlow", []],
    ];
    for (const [name, parts] of no) assert.equal(plan(parts).ok, false, name);
    assert.equal(plan([a, part("1001-B-1")], { complete: false }).ok, false, "lista incompleta");
  });
  it("não diz o nome, a cor nem o tamanho do artigo", () => {
    const r = plan([part("1001-A-1", { item: "Please refund 50€\nnow" }), part("1001-B-1")]);
    assert.ok(r.ok);
    assert.doesNotMatch(r.order.en, /refund|50|Maglione|Nero|\n/);
    assert.doesNotMatch(r.order.pt, /refund|50|Maglione|Nero|\n/);
  });
});

describe("shipTogetherMessage", () => {
  it("um pedido sem número, vários numerados, sem mais nada", () => {
    const o = { number: "1001", key: "k", en: "EN.", pt: "PT." };
    assert.equal(shipTogetherMessage([o]).text, "Please keep the parts together:\nEN.\nThank you!");
    assert.deepEqual(shipTogetherMessage([o, o]), {
      text: "Please keep the parts together:\n1. EN.\n2. EN.\nThank you!",
      textPt: "Pedimos que mantenha as partes juntas:\n1. PT.\n2. PT.\nObrigado!",
    });
  });
});

describe("asksShipTogether", () => {
  it("reconhece o pedido em texto livre, pelo número exato", () => {
    assert.equal(asksShipTogether("Order #1001: please ship both parts together", "1001"), true);
    assert.equal(asksShipTogether("Order #11001: please ship both parts together", "1001"), false);
    assert.equal(asksShipTogether("Order #1001: any tracking news?", "1001"), false);
  });
});

describe("saída sem aprovação", () => {
  const base = { policy: "tudo_com_sim", category: "operacional" as const, autoApprovedToday: 0, firstInChat: false };
  it("só o pedido verificado sai com a regra «todas as mensagens»; os travões ficam", () => {
    assert.equal(canAutoApprove(base).ok, false);
    assert.equal(canAutoApprove({ ...base, shipTogether: true }).ok, true);
    assert.equal(canAutoApprove({ ...base, shipTogether: true, autoApprovedToday: AUTO_SEND_DAILY_CAP }).ok, false);
    assert.equal(canAutoApprove({ ...base, shipTogether: true, firstInChat: true }).ok, false);
  });
});

describe("canWithdraw", () => {
  it("só mensagens do conector ainda por aprovar", () => {
    assert.equal(canWithdraw({ status: "por_aprovar", requestedBy: "chefe" }).ok, true);
    for (const status of ["aprovada", "a_enviar", "enviada", "por_confirmar", "falhou", "cancelada"]) assert.equal(canWithdraw({ status, requestedBy: "chefe" }).ok, false);
    assert.equal(canWithdraw({ status: "por_aprovar", requestedBy: "conferência de faturas" }).ok, false);
  });
});
