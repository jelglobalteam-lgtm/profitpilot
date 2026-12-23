import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { orderNetRevenue, orderRefundedAmount } from "../src/lib/order-revenue.ts";

describe("orderNetRevenue", () => {
  it("subtotal − reembolso", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 100, totalPrice: 110, refunded: 20 }),
      80,
    );
  });

  it("encomenda editada: subtotal original > total actual sem reembolso", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 71.42, totalPrice: 39.95, refunded: 0 }),
      39.95,
    );
  });

  it("fallback para total quando não há subtotal", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 0, totalPrice: 50, refunded: 10 }),
      40,
    );
  });

  // Valores inventados. netPayment = recebido − devolvido.
  it("reembolso que retirou o artigo não se desconta duas vezes", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 40, totalPrice: 40, refunded: 60, netPayment: 40 }),
      40,
    );
  });

  it("reembolso em dinheiro, sem retirar artigos, desconta-se todo", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 100, totalPrice: 105, refunded: 10, netPayment: 95 }),
      90,
    );
  });

  it("reembolso misto: só se desconta o que o total ainda não mostra", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 50, totalPrice: 50, refunded: 60, netPayment: 40 }),
      40,
    );
  });

  it("reembolso total fica a zero, com ou sem artigos retirados", () => {
    assert.equal(orderNetRevenue({ subtotal: 50, totalPrice: 50, refunded: 50, netPayment: 0 }), 0);
    assert.equal(orderNetRevenue({ subtotal: 0, totalPrice: 0, refunded: 50, netPayment: 0 }), 0);
  });

  it("cobrança por entrar não conta como reembolso", () => {
    assert.equal(
      orderNetRevenue({ subtotal: 100, totalPrice: 100, refunded: 10, netPayment: 0 }),
      90,
    );
  });
});

describe("orderRefundedAmount", () => {
  it("ignora cobranças devolvidas em tentativas de pagamento falhadas", () => {
    assert.equal(orderRefundedAmount(200, []), 0);
    assert.equal(
      orderNetRevenue({ subtotal: 100, totalPrice: 100, refunded: 0, netPayment: 100 }),
      100,
    );
  });

  it("mantém os reembolsos registados", () => {
    assert.equal(orderRefundedAmount(30, [0, 10.1, 19.9]), 30);
  });
});
