import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeBerAnalysis, orderPaysEuFee } from "../src/lib/ber-analysis-core.ts";
import { failedUpsellLines, removedLinesEqual, removedOrderLines } from "../src/lib/order-removed-lines.ts";

const close = (a: number | null, b: number, eps = 0.001) => {
  assert.ok(a != null, "valor nulo");
  assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
};

// Valores inventados: pago 90, preço de hoje 100, custo 30, taxa UE 5, taxas 5.
const casaco = {
  key: "a",
  title: "Casaco de teste",
  units: 1,
  paidRevenue: 90,
  currentListRevenue: 100,
  productCost: 30,
  euFee: 5,
  paymentFees: 5,
};
const base = { orders: 1, adSpend: 40, agencyFee: 4, priceEuFee: 5 };

describe("computeBerAnalysis", () => {
  it("calcula os quatro BER e o ROAS mínimo por produto", () => {
    const r = computeBerAnalysis({ ...base, lines: [casaco] }).rows[0]!;
    close(r.productUe.ber, 100 / 65);
    close(r.real.ber, 90 / 50);
    close(r.listed.ber, 100 / (65 - 100 * (5 / 90)));
    close(r.realWithAgency.ber, 90 / 46);
    close(r.roasBreakEven, (90 / 50) * 1.1);
  });

  it("a taxa UE conta inteira no BER da regra de preço e repartida nos outros", () => {
    const { rows, totals: t } = computeBerAnalysis({ ...base, lines: [{ ...casaco, euFee: 2.5 }] });
    const r = rows[0]!;
    close(r.productUe.margin, 65);
    close(r.productUe.ber, 100 / 65);
    close(r.real.margin, 52.5);
    close(r.listed.margin, 67.5 - 100 * (5 / 90));
    close(t.berProductUe, 100 / 65);
    close(t.listedMargin, r.listed.margin);
    close(t.grossMargin, 52.5);
  });

  it("junta linhas do mesmo produto e soma os totais", () => {
    const { rows, totals: t } = computeBerAnalysis({
      ...base,
      lines: [casaco, { ...casaco, paidRevenue: 100 }, { ...casaco, key: "b", title: "Outro" }],
    });
    assert.deepEqual(rows.map((r) => [r.key, r.units]), [["a", 2], ["b", 1]]);
    close(t.revenue, 280);
    close(t.grossMargin, 280 - 90 - 15 - 15);
    close(t.roas, 7);
    close(t.roasBreakEven, (280 / 160) * 1.1);
    close(t.result, 160 - 44);
  });

  it("no ROAS mínimo o resultado é zero", () => {
    const first = computeBerAnalysis({ ...base, lines: [casaco] }).totals;
    const spend = first.revenue / first.roasBreakEven!;
    const { totals } = computeBerAnalysis({ ...base, lines: [casaco], adSpend: spend, agencyFee: spend * 0.1 });
    close(totals.result, 0);
  });

  it("sem gasto registado não há ROAS", () => {
    const { totals } = computeBerAnalysis({ ...base, lines: [casaco], adSpend: null, agencyFee: 0 });
    assert.equal(totals.roas, null);
    close(totals.roasBreakEven, 90 / 50);
  });

  it("com o gasto ainda a zero, o ROAS mínimo usa a comissão habitual", () => {
    const { totals } = computeBerAnalysis({ ...base, lines: [casaco], adSpend: 0, agencyFee: 0, usualAgencyRate: 0.1 });
    assert.equal(totals.roas, null);
    close(totals.roasBreakEven, (90 / 50) * 1.1);
  });

  it("sem margem ou sem custo conhecido não há BER", () => {
    const loss = computeBerAnalysis({ ...base, lines: [{ ...casaco, productCost: 95 }] }).rows[0]!;
    assert.equal(loss.real.ber, null);
    const noCost = computeBerAnalysis({
      ...base,
      lines: [{ ...casaco, productCost: 0, unitsMissingCost: 1 }],
    }).rows[0]!;
    assert.equal(noCost.real.ber, null);
    assert.equal(noCost.productUe.ber, null);
    const partial = computeBerAnalysis({
      ...base,
      lines: [casaco, { ...casaco, productCost: 0, unitsMissingCost: 1 }],
    }).rows[0]!;
    assert.equal(partial.unitsMissingCost, 1);
    close(partial.real.ber, 180 / 130);
  });

  it("encomendas devolvidas por inteiro contam só nos totais", () => {
    const { rows, totals } = computeBerAnalysis({
      ...base,
      lines: [casaco],
      unassigned: { orders: 1, protection: 0, revenue: 0, productCost: 0, euFee: 5, paymentFees: 2 },
    });
    assert.equal(rows.length, 1);
    close(rows[0]!.real.margin, 50);
    close(totals.grossMargin, 43);
    assert.equal(totals.unassignedOrders, 1);
  });
  it("a proteção de envio conta nos totais e não como artigo", () => {
    const { rows, totals } = computeBerAnalysis({
      ...base,
      lines: [casaco],
      unassigned: { orders: 0, protection: 5, revenue: 5, productCost: 0, euFee: 0, paymentFees: 0.25 },
    });
    assert.equal(rows.length, 1);
    assert.equal(totals.units, 1);
    assert.equal(totals.unitsMissingCost, 0);
    assert.equal(totals.unassignedOrders, 0);
    close(totals.revenue, 95);
    close(totals.protectionRevenue, 5);
    close(totals.grossMargin, 95 - 30 - 5 - 5.25);
  });

});

describe("orderPaysEuFee", () => {
  const it_ = { shippingCountryCode: "IT", financialStatus: "paid", fulfillmentStatus: "fulfilled" };
  it("segue o país, a data e o que foi mesmo enviado", () => {
    assert.equal(orderPaysEuFee(it_, "2026-12-01", "eu_shipping_only"), true);
    assert.equal(orderPaysEuFee({ ...it_, shippingCountryCode: "GB" }, "2026-12-01", "eu_shipping_only"), false);
    assert.equal(orderPaysEuFee(it_, "2026-06-25", "eu_shipping_only"), false);
    assert.equal(orderPaysEuFee(it_, "2026-12-01", "none"), false);
    assert.equal(
      orderPaysEuFee({ ...it_, financialStatus: "refunded", fulfillmentStatus: "unfulfilled" }, "2026-12-01", "all_paid_orders"),
      false,
    );
    assert.equal(orderPaysEuFee({ ...it_, financialStatus: "refunded" }, "2026-12-01", "eu_shipping_only"), true);
  });
});

describe("artigos retirados da encomenda", () => {
  const node = (quantity: number, currentQuantity: number | null) => ({
    quantity,
    currentQuantity,
    title: "Extra",
    product: { id: "p1" },
    originalUnitPriceSet: { shopMoney: { amount: "50.00" } },
  });

  it("guarda só o que saiu", () => {
    const removed = removedOrderLines([node(1, 1), node(2, 1), node(1, null)]);
    assert.deepEqual(removed, [{ productId: "p1", title: "Extra", quantity: 1, unitPrice: 50 }]);
    assert.equal(removedLinesEqual(removed, removed), true);
    assert.equal(removedLinesEqual(removed, []), false);
  });

  it("uma troca por outro artigo não conta como saída", () => {
    assert.deepEqual(removedOrderLines([node(1, 0), node(1, 1)]), []);
    assert.equal(removedOrderLines([node(1, 1), node(1, 0)]).length, 1);
  });

  it("usa o preço com desconto quando a Shopify o dá", () => {
    const [line] = removedOrderLines([
      node(1, 1),
      { ...node(1, 0), discountedUnitPriceAfterAllDiscountsSet: { shopMoney: { amount: "45.00" } } },
    ]);
    assert.equal(line!.unitPrice, 45);
  });

  it("só é venda extra falhada quando não houve reembolso nem cancelamento", () => {
    const removedLines = removedOrderLines([node(1, 0)]);
    assert.deepEqual(failedUpsellLines({ refunded: 0, removedLines }), { units: 1, value: 50 });
    assert.equal(failedUpsellLines({ refunded: 50, removedLines }).units, 0);
    assert.equal(failedUpsellLines({ cancelledAt: new Date(), removedLines }).units, 0);
    assert.equal(failedUpsellLines({}).units, 0);
  });
});
