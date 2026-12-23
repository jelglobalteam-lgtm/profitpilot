import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  computePayoutNetInStoreCurrency,
  deriveShopifyFxRate,
  orderStoreAmountForBalanceTx,
  shopifyPayoutLegacyId,
} from "../src/lib/payout-shopify-fx.ts";
import {
  shopifyOrderConversionPercent,
} from "../src/lib/fee-schedule.ts";

describe("shopifyPayoutLegacyId", () => {
  it("extrai ID numérico do GID", () => {
    assert.equal(
      shopifyPayoutLegacyId("gid://shopify/ShopifyPaymentsPayout/74170105928"),
      "74170105928",
    );
  });
});

describe("deriveShopifyFxRate", () => {
  it("calcula EUR por USD a partir de pares de BTs", () => {
    const rate = deriveShopifyFxRate([
      { storeAmount: 92, payoutAmount: 100 },
      { storeAmount: 46, payoutAmount: 50 },
    ]);
    assert.equal(rate, 0.92);
  });
});

describe("computePayoutNetInStoreCurrency", () => {
  it("soma valores na moeda da loja e converte órfãos com taxa Shopify", () => {
    const orders = new Map([
      [
        "gid://shopify/Order/1",
        { totalPrice: 100, netRevenue: 100, refunded: 0, fees: 3 },
      ],
    ]);
    const { netStore, fxRate, usedShopifyRate } = computePayoutNetInStoreCurrency(
      [
        {
          type: "CHARGE",
          netPayout: 100,
          associatedOrderId: "gid://shopify/Order/1",
          adjustmentsStoreAmount: null,
        },
        {
          type: "ADJUSTMENT",
          netPayout: -5,
          associatedOrderId: null,
          adjustmentsStoreAmount: null,
        },
      ],
      orders,
      null,
    );
    assert.equal(fxRate, 0.97);
    assert.equal(usedShopifyRate, true);
    assert.equal(netStore, 92.15);
  });
});

describe("computePayoutNetInStoreCurrency com todos os movimentos do payout", () => {
  const charge = (id: string, netPayout: number) => ({
    type: "CHARGE",
    netPayout,
    associatedOrderId: id,
    adjustmentsStoreAmount: null,
  });
  const transfer = (netPayout: number) => ({
    type: "TRANSFER",
    netPayout,
    associatedOrderId: null,
    adjustmentsStoreAmount: null,
  });
  const order = (totalPrice: number, refunded = 0) => ({
    totalPrice,
    netRevenue: totalPrice,
    refunded,
    fees: 0,
  });

  it("a transferência para o banco não anula as vendas", () => {
    const r = computePayoutNetInStoreCurrency(
      [charge("a", 200), transfer(-200)],
      new Map([["a", order(180)]]),
      0.92,
    );
    assert.equal(r.netStore, 180);
    assert.equal(r.usedShopifyRate, true);
  });

  it("uma encomenda com duas cobranças não conta duas vezes", () => {
    const r = computePayoutNetInStoreCurrency(
      [charge("a", 100), charge("a", 50), charge("b", 200), transfer(-350)],
      new Map([
        ["a", order(135)],
        ["b", order(180)],
      ]),
      0.92,
    );
    assert.equal(r.fxRate, 0.9);
    assert.equal(r.netStore, 315);
  });

  it("com reembolso, desconta-o do que foi pago", () => {
    const r = computePayoutNetInStoreCurrency(
      [
        charge("a", 100),
        { ...charge("a", -100), type: "REFUND" },
        charge("b", 200),
        transfer(-200),
      ],
      new Map([
        ["a", order(0, 90)],
        ["b", order(180)],
      ]),
      0.92,
    );
    assert.equal(r.netStore, 180);
  });

  it("usa a taxa de mercado quando a das encomendas está longe dela", () => {
    const r = computePayoutNetInStoreCurrency(
      [charge("a", 100), transfer(-100)],
      new Map([["a", order(180)]]),
      0.92,
    );
    assert.equal(r.netStore, 92);
    assert.equal(r.usedShopifyRate, false);
  });
});

describe("orderStoreAmountForBalanceTx", () => {
  it("usa total − reembolsos − taxas para CHARGE", () => {
    const amt = orderStoreAmountForBalanceTx(
      {
        type: "CHARGE",
        netPayout: 50,
        associatedOrderId: "gid://shopify/Order/1",
        adjustmentsStoreAmount: null,
      },
      { totalPrice: 100, netRevenue: 100, refunded: 10, fees: 3 },
    );
    assert.equal(amt, 87);
  });
});

describe("shopifyOrderConversionPercent", () => {
  it("aplica +2% quando loja EUR e payout USD", () => {
    assert.equal(
      shopifyOrderConversionPercent({
        currency: "EUR",
        paymentsPayoutCurrency: "USD",
      }),
      2,
    );
    assert.equal(
      shopifyOrderConversionPercent({
        currency: "EUR",
        paymentsPayoutCurrency: "EUR",
      }),
      0,
    );
  });
});
