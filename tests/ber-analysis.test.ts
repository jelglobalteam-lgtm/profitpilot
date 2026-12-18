import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { computeBerAnalysis } from "../src/lib/ber-analysis-core.ts";

const close = (a: number | null, b: number, eps = 0.01) => {
  assert.ok(a != null, "valor nulo");
  assert.ok(Math.abs(a - b) <= eps, `${a} ≠ ${b}`);
};

describe("computeBerAnalysis", () => {
  // Guido (RivaSylt, 3 dez): pago 72,21 €, anunciado 84,95 €, custo 32,40 €, taxa UE 5 €.
  const guido = {
    key: "guido",
    title: "Guido",
    units: 1,
    paidRevenue: 72.21,
    listRevenueAtSale: 84.95,
    currentListRevenue: 84.95,
    productCost: 32.4,
    euFee: 5,
    paymentFees: 3.87,
  };

  it("calcula os quatro BER por produto", () => {
    const { rows } = computeBerAnalysis({
      lines: [guido],
      orders: 1,
      adSpend: 40,
      agencyFee: 4,
    });
    const r = rows[0]!;
    close(r.primeUe.margin, 47.55);
    close(r.primeUe.ber, 84.95 / 47.55);
    close(r.real.margin, 30.94);
    close(r.real.ber, 2.33);
    // Taxas ao preço anunciado na mesma % do produto (3,87 / 72,21).
    close(r.listed.fees, 84.95 * (3.87 / 72.21));
    close(r.listed.ber, 84.95 / (84.95 - 32.4 - 5 - 84.95 * (3.87 / 72.21)));
    // Produto único: leva a comissão toda.
    close(r.realWithAgency.agencyFee, 4);
    close(r.realWithAgency.ber, 72.21 / (30.94 - 4));
  });

  it("agrega linhas do mesmo produto e totais do período", () => {
    const a = computeBerAnalysis({
      lines: [
        guido,
        { ...guido, paidRevenue: 84.95, paymentFees: 4.55 },
        {
          key: "luciano",
          title: "Luciano",
          units: 1,
          paidRevenue: 44.95,
          listRevenueAtSale: 44.95,
          currentListRevenue: 44.95,
          productCost: 16.94,
          euFee: 5,
          paymentFees: 2.41,
        },
      ],
      orders: 3,
      adSpend: 100,
      agencyFee: 10,
    });
    assert.equal(a.rows.length, 2);
    assert.equal(a.rows[0]!.key, "guido");
    assert.equal(a.rows[0]!.units, 2);
    const t = a.totals;
    close(t.revenue, 72.21 + 84.95 + 44.95);
    close(t.productCost, 32.4 * 2 + 16.94);
    close(t.euFees, 15);
    const margin = t.revenue - t.productCost - 15 - (3.87 + 4.55 + 2.41);
    close(t.grossMargin, margin);
    close(t.roas, t.revenue / 100);
    close(t.roasBreakEven, (t.revenue / margin) * 1.1);
    close(t.result, margin - 110);
  });

  it("sem gasto registado: ROAS nulo e mínimo só com BER", () => {
    const { totals } = computeBerAnalysis({
      lines: [guido],
      orders: 1,
      adSpend: null,
      agencyFee: 0,
    });
    assert.equal(totals.roas, null);
    close(totals.roasBreakEven, 2.33);
  });

  it("margem negativa devolve BER nulo", () => {
    const { rows } = computeBerAnalysis({
      lines: [{ ...guido, productCost: 80 }],
      orders: 1,
      adSpend: 10,
      agencyFee: 1,
    });
    assert.equal(rows[0]!.real.ber, null);
  });
});
