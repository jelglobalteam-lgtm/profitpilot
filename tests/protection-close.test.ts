import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { canClose, closeInStore, fulfillmentMutations, onlyProtectionLeft, protectionFulfillments, type CloseGql, type CloseOrder, type FulfillmentOrderRow } from "../src/lib/protection-close-core.ts";

const PROTECTION = "Protezione Spedizione";
const line = (title: string, unfulfilledQuantity: number) => ({ title, unfulfilledQuantity });
const sent = (titles: string[], status = "SUCCESS") => ({ status, fulfillmentLineItems: { nodes: titles.map((title) => ({ lineItem: { title } })) } });
const order = (lines: ReturnType<typeof line>[], fulfillments: ReturnType<typeof sent>[], over: Partial<CloseOrder> = {}): CloseOrder => ({
  id: "o1", name: "#1001", cancelledAt: null, lineItems: { pageInfo: { hasNextPage: false }, nodes: lines }, fulfillments, ...over,
});
const row = (items: [string, number][], over: Partial<FulfillmentOrderRow> = {}): FulfillmentOrderRow => ({
  id: "fo1", status: "OPEN", supportedActions: [{ action: "CREATE_FULFILLMENT" }],
  lineItems: { pageInfo: { hasNextPage: false }, nodes: items.map(([title, remainingQuantity], i) => ({ id: `l${i}`, remainingQuantity, requiresShipping: title !== PROTECTION, lineItem: { title } })) }, ...over,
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

  it("não toca numa linha com o nome da proteção que afinal se envia", () => {
    const r = row([[PROTECTION, 1]]);
    r.lineItems.nodes[0].requiresShipping = true;
    assert.deepEqual(protectionFulfillments([r]), []);
  });

  it("sem as duas permissões fica desligada", () => {
    assert.ok(!canClose(["write_orders", "read_fulfillments"]));
    assert.ok(!canClose(["read_merchant_managed_fulfillment_orders"]));
    assert.ok(canClose(["read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"]));
  });
});

describe("a volta da noite", () => {
  const SCOPES = ["read_merchant_managed_fulfillment_orders", "write_merchant_managed_fulfillment_orders"];
  const ready = (id: string) => order([line(PROTECTION, 1), line("Casaco de teste", 0)], [sent(["Casaco de teste"])], { id, name: `#${id}` });
  const shop = (scopes: string[], orders: CloseOrder[], bad: string[] = []) => {
    const writes: string[] = [];
    const gql = (async (query: string, v: Record<string, never>) => {
      if (query.includes("accessScopes")) return { currentAppInstallation: { accessScopes: scopes.map((handle) => ({ handle })) } };
      if (query.includes("orders(first")) return { orders: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: orders } };
      if (query.includes("fulfillmentOrders")) return { order: { fulfillmentOrders: { nodes: [row([[PROTECTION, 1]], { id: v.id })] } } };
      const { notifyCustomer, lineItemsByFulfillmentOrder: [{ fulfillmentOrderId }] } = v.fulfillment as { notifyCustomer: boolean; lineItemsByFulfillmentOrder: { fulfillmentOrderId: string }[] };
      assert.equal(notifyCustomer, false);
      if (bad.includes(fulfillmentOrderId)) return { fulfillmentCreate: { fulfillment: null, userErrors: [{ message: "recusado" }] } };
      writes.push(fulfillmentOrderId);
      return { fulfillmentCreate: { fulfillment: { status: "SUCCESS" }, userErrors: [] } };
    }) as unknown as CloseGql;
    return { gql, writes };
  };
  const yes = async () => true;

  it("uma encomenda que falha não trava as outras nem apaga a conta", async () => {
    const s = shop(SCOPES, [ready("1001"), ready("1002"), ready("1003")], ["1002"]);
    assert.deepEqual(await closeInStore(s.gql, new Date(), yes), { closed: 2, errors: ["#1002: recusado"] });
    assert.deepEqual(s.writes, ["1001", "1003"]);
  });

  it("diz que não conseguiu quando a Shopify não mostra a proteção, e não perde a conta se a leitura seguinte falhar", async () => {
    const s = shop(SCOPES, [ready("1001")]);
    const blind = (async (query: string, v: Record<string, never>) => (query.includes("fulfillmentOrders") ? { order: { fulfillmentOrders: { nodes: [] } } } : s.gql(query, v))) as unknown as CloseGql;
    assert.deepEqual(await closeInStore(blind, new Date(), yes), { closed: 0, errors: ["#1001: a Shopify não deixa fechar a proteção."] });
    let page = 0;
    const cut = (async (query: string, v: Record<string, never>) => {
      if (!query.includes("orders(first")) return s.gql(query, v);
      if (page++) throw new Error("sem resposta");
      return { orders: { pageInfo: { hasNextPage: true, endCursor: "c" }, nodes: [ready("1001")] } };
    }) as unknown as CloseGql;
    assert.deepEqual(await closeInStore(cut, new Date(), yes), { closed: 1, errors: ["Leitura das encomendas: sem resposta"] });
  });

  it("quando o tempo acaba, pára também as leituras e guarda a conta", async () => {
    const s = shop(SCOPES, [ready("1001"), ready("1002"), ready("1003")]);
    let reads = 0;
    const gql = (async (query: string, v: Record<string, never>) => {
      if (!query.includes("fulfillmentOrders")) return s.gql(query, v);
      if (reads++) throw new Error("sem resposta");
      return s.gql(query, v);
    }) as unknown as CloseGql;
    // Página, 1.ª encomenda, escrita, 2.ª encomenda; na 3.ª já não há tempo.
    let left = 4;
    assert.deepEqual(await closeInStore(gql, new Date(), async () => left-- > 0), { closed: 1, errors: ["#1002: sem resposta"] });
    assert.equal(reads, 2);
  });

  it("sem permissão, parada ou com roupa por sair, não escreve nada", async () => {
    const off = shop(["write_orders"], [ready("1001")]);
    assert.deepEqual(await closeInStore(off.gql, new Date(), yes), { closed: 0, errors: [] });
    const paused = shop(SCOPES, [ready("1001")]);
    assert.deepEqual(await closeInStore(paused.gql, new Date(), async () => false), { closed: 0, errors: [] });
    const waiting = shop(SCOPES, [order([line(PROTECTION, 1), line("Casaco de teste", 1)], [])]);
    assert.deepEqual(await closeInStore(waiting.gql, new Date(), yes), { closed: 0, errors: [] });
    assert.deepEqual([...off.writes, ...paused.writes, ...waiting.writes], []);
  });
});

describe("conector: envios", () => {
  it("recusa tudo o que dê artigos como enviados ou mexa num envio", () => {
    assert.deepEqual(fulfillmentMutations("mutation { a: fulfillmentCreate(fulfillment: {}) { userErrors { message } } }"), ["fulfillmentCreate"]);
    for (const m of ["fulfillmentCreateV2", "fulfillmentCancel", "fulfillmentEventCreate", "fulfillmentTrackingInfoUpdate", "fulfillmentTrackingInfoUpdateV2", "fulfillmentOrderMove", "fulfillmentOrdersSetFulfillmentDeadline", "fulfillmentServiceDelete"])
      assert.deepEqual(fulfillmentMutations(`mutation M($i: ID!) { ${m} (id: $i) { userErrors { message } } }`), [m]);
  });
  it("não se contorna com vírgulas, textos ou comentários", () => {
    assert.deepEqual(fulfillmentMutations("mutation { fulfillmentCreate,(fulfillment: {}) { userErrors { message } } }"), ["fulfillmentCreate"]);
    assert.deepEqual(fulfillmentMutations('mutation { a: tagsAdd(id: "x", tags: ["#"]) { node { id } } fulfillmentCreate(fulfillment: {}) { userErrors { message } } }'), ["fulfillmentCreate"]);
    assert.deepEqual(fulfillmentMutations('mutation { # "\n fulfillmentCreate(fulfillment: {}) { userErrors { message } } # "\n }'), ["fulfillmentCreate"]);
    assert.deepEqual(fulfillmentMutations('mutation { tagsAdd(tags: ["""a""""]) { id } fulfillmentCreate(note: ["", """b""""]) { id } }'), ["fulfillmentCreate"]);
  });
  it("não trava leituras nem outras alterações que falem de envios", () => {
    assert.deepEqual(fulfillmentMutations("{ order(id: 1) { fulfillmentOrders(first: 5) { nodes { id } } } }"), []);
    assert.deepEqual(fulfillmentMutations("mutation { orderUpdate(input: {}) { order { displayFulfillmentStatus fulfillments(first: 2) { id } fulfillmentOrders(first: 2) { nodes { id } } } } }"), []);
  });
});
