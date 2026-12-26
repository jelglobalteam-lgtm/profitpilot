import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canClose, fulfillmentMutations, onlyProtectionLeft, protectionFulfillments, type CloseOrder, type FulfillmentOrderRow } from "../src/lib/protection-close-core.ts";

const PROTECTION = "Protezione Spedizione";
const line = (title: string, unfulfilledQuantity: number) => ({ title, unfulfilledQuantity });
const sent = (titles: string[], status = "SUCCESS") => ({ status, fulfillmentLineItems: { nodes: titles.map((title) => ({ lineItem: { title } })) } });
const order = (lines: ReturnType<typeof line>[], fulfillments: ReturnType<typeof sent>[], over: Partial<CloseOrder> = {}): CloseOrder => ({
  id: "o1", name: "#1001", cancelledAt: null, lineItems: { pageInfo: { hasNextPage: false }, nodes: lines }, fulfillments, ...over,
});
const row = (items: [string, number][], over: Partial<FulfillmentOrderRow> = {}): FulfillmentOrderRow => ({
  id: "fo1", status: "OPEN", supportedActions: [{ action: "CREATE_FULFILLMENT" }],
  lineItems: { pageInfo: { hasNextPage: false }, nodes: items.map(([title, remainingQuantity], i) => ({ id: `l${i}`, remainingQuantity, lineItem: { title } })) }, ...over,
});

describe("fechar a proteção de envio", () => {
  const shipped = [sent(["Casaco de teste"])];

  it("só depois de a roupa ter saído toda", () => {
    assert.ok(onlyProtectionLeft(order([line(PROTECTION, 1), line("Casaco de teste", 0)], shipped)));
    assert.ok(!onlyProtectionLeft(order([line(PROTECTION, 1), line("Casaco de teste", 1)], [])));
    assert.ok(!onlyProtectionLeft(order([line(PROTECTION, 1), line("Casaco de teste", 0), line("Calças de teste", 1)], shipped)));
  });

  it("não fecha sem um envio a sério, cancelada, já fechada ou lida a meio", () => {
    const lines = [line(PROTECTION, 1), line("Casaco de teste", 0)];
    assert.ok(!onlyProtectionLeft(order(lines, [])), "artigo retirado antes de sair");
    assert.ok(!onlyProtectionLeft(order(lines, [sent(["Casaco de teste"], "CANCELLED")])));
    assert.ok(!onlyProtectionLeft(order(lines, [sent([PROTECTION])])));
    assert.ok(!onlyProtectionLeft(order(lines, shipped, { cancelledAt: "2026-12-26T00:00:00Z" })));
    assert.ok(!onlyProtectionLeft(order([line(PROTECTION, 0), line("Casaco de teste", 0)], shipped)));
    assert.ok(!onlyProtectionLeft(order(lines, shipped, { lineItems: { pageInfo: { hasNextPage: true }, nodes: lines } })));
  });

  it("pede só as linhas da proteção, escritas uma a uma, e nunca avisa o cliente", () => {
    assert.deepEqual(protectionFulfillments([row([[PROTECTION, 1]]), row([["Casaco de teste", 0]], { id: "fo2", status: "CLOSED" })]), [
      { notifyCustomer: false, lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: "fo1", fulfillmentOrderLineItems: [{ id: "l0", quantity: 1 }] }] },
    ]);
    // Roupa já enviada na mesma fulfillment order: a linha dela não entra.
    assert.deepEqual(protectionFulfillments([row([["Casaco de teste", 0], [PROTECTION, 1]])])[0].lineItemsByFulfillmentOrder[0].fulfillmentOrderLineItems, [{ id: "l1", quantity: 1 }]);
  });

  it("não toca numa fulfillment order com roupa por enviar, retida ou lida a meio", () => {
    assert.deepEqual(protectionFulfillments([row([[PROTECTION, 1], ["Casaco de teste", 1]])]), []);
    assert.deepEqual(protectionFulfillments([row([[PROTECTION, 1]], { status: "ON_HOLD" })]), []);
    assert.deepEqual(protectionFulfillments([row([[PROTECTION, 1]], { supportedActions: [] })]), []);
    const half = row([[PROTECTION, 1]]);
    assert.deepEqual(protectionFulfillments([{ ...half, lineItems: { ...half.lineItems, pageInfo: { hasNextPage: true } } }]), []);
  });

  it("sem as duas permissões fica desligada", () => {
    assert.ok(!canClose(["write_orders", "read_fulfillments"]));
    assert.ok(!canClose(["read_merchant_managed_fulfillment_orders"]));
    assert.ok(canClose(["read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"]));
  });
});

describe("conector: envios", () => {
  it("recusa tudo o que dê artigos como enviados ou mexa num envio", () => {
    assert.deepEqual(fulfillmentMutations("mutation { a: fulfillmentCreate(fulfillment: {}) { userErrors { message } } }"), ["fulfillmentCreate"]);
    for (const m of ["fulfillmentCreateV2", "fulfillmentCancel", "fulfillmentEventCreate", "fulfillmentTrackingInfoUpdate", "fulfillmentTrackingInfoUpdateV2", "fulfillmentOrderMove", "fulfillmentOrdersSetFulfillmentDeadline"])
      assert.deepEqual(fulfillmentMutations(`mutation M($i: ID!) { ${m} (id: $i) { userErrors { message } } }`), [m]);
  });
  it("não trava leituras nem outras alterações que falem de envios", () => {
    assert.deepEqual(fulfillmentMutations("{ order(id: 1) { fulfillmentOrders(first: 5) { nodes { id } } } }"), []);
    assert.deepEqual(fulfillmentMutations("mutation { orderUpdate(input: {}) { order { displayFulfillmentStatus fulfillments(first: 2) { id } } } }"), []);
  });
});
