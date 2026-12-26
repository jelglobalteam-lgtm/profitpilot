import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isProtectionFulfillment, isShippingProtection, onlyShippingProtection, shippedFulfillmentStatus, splitProtection } from "../src/lib/shipping-protection.ts";

describe("proteção de envio", () => {
  it("reconhece o título de cada loja e não confunde outros artigos", () => {
    assert.ok(isShippingProtection("Protezione Spedizione"));
    assert.ok(isShippingProtection(" shipping protection "));
    assert.ok(isShippingProtection("Verzendbescherming"));
    assert.ok(!isShippingProtection("Casaco com proteção"));
    assert.ok(!isShippingProtection(null));
  });

  it("dá a encomenda por enviada quando só falta a proteção", () => {
    const casaco = { title: "Casaco de teste", unfulfilledQuantity: 0 };
    const protecao = { title: "Protezione Spedizione", unfulfilledQuantity: 1 };
    assert.equal(shippedFulfillmentStatus("partially_fulfilled", [casaco, protecao]), "fulfilled");
    // Lido diretamente na Shopify, o estado vem em maiúsculas.
    assert.equal(shippedFulfillmentStatus("PARTIALLY_FULFILLED", [casaco, protecao]), "FULFILLED");
  });

  it("sabe quando a encomenda não tem nada para enviar", () => {
    const protecao = { title: "Protezione Spedizione", quantity: 1 };
    assert.ok(onlyShippingProtection([protecao]));
    assert.ok(!onlyShippingProtection([protecao, { title: "Casaco de teste", quantity: 1 }]));
    assert.ok(!onlyShippingProtection([]));
  });

  it("não confunde o processamento da proteção com um envio", () => {
    assert.ok(isProtectionFulfillment(["Protezione Spedizione"]));
    assert.ok(!isProtectionFulfillment(["Protezione Spedizione", "Casaco de teste"]));
    assert.ok(!isProtectionFulfillment(["Casaco de teste"]));
    assert.ok(!isProtectionFulfillment([]));
  });

  it("não esconde artigos por enviar nem mexe nos outros estados", () => {
    const casaco = { title: "Casaco de teste", unfulfilledQuantity: 1 };
    const protecao = { title: "Protezione Spedizione", unfulfilledQuantity: 1 };
    assert.equal(shippedFulfillmentStatus("partially_fulfilled", [casaco, protecao]), "partially_fulfilled");
    assert.equal(shippedFulfillmentStatus("partially_fulfilled", [{ ...casaco, unfulfilledQuantity: null }, protecao]), "partially_fulfilled");
    assert.equal(shippedFulfillmentStatus("partially_fulfilled", []), "partially_fulfilled");
    assert.equal(shippedFulfillmentStatus("unfulfilled", [protecao]), "unfulfilled");
  });

  it("separa a proteção dos artigos e guarda o valor dela", () => {
    const casaco = { title: "Casaco de teste", quantity: 2, unitPrice: 50 };
    const r = splitProtection([casaco, { title: "Shipping Protection", quantity: 1, unitPrice: 4.9 }]);
    assert.deepEqual(r.goods, [casaco]);
    assert.equal(r.protectionValue, 4.9);
  });
});
