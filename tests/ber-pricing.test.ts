import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  breakEvenRoas,
  ceilToPriceEnding,
  checkPoints,
  eurToStore,
  isValidRule,
  minPriceForRule,
  priceByRule,
  priceOptions,
  refusePrice,
  reprice,
  type PricePoint,
  type PriceRule,
} from "../src/lib/ber-pricing-core.ts";

// Valores inventados.
const ber: PriceRule = { mode: "ber", ber: 1.7, marginEur: 35 };
const margem: PriceRule = { ...ber, mode: "margem" };
const ambas: PriceRule = { ...ber, mode: "ambas" };
const p = (price: number, cost: number | null, compareAt: number | null = null): PricePoint => ({ price, cost, compareAt });
const near = (a: number | null, b: number, eps = 0.005) => assert.ok(a != null && Math.abs(a - b) <= eps, `${a} ≠ ${b}`);

describe("regra de preço", () => {
  it("as duas regras dão o mesmo preço quando o custo total é 24,50 €", () => {
    near(minPriceForRule(19.5, 5, ber, "EUR"), 59.5);
    near(minPriceForRule(19.5, 5, margem, "EUR"), 59.5);
  });

  it("abaixo desse custo manda a margem, acima manda o BER", () => {
    near(minPriceForRule(10, 5, ambas, "EUR"), 50);
    near(minPriceForRule(35, 5, ambas, "EUR"), 40 * (1.7 / 0.7));
  });

  it("acerta sempre para cima, para o preço cumprir a regra", () => {
    assert.equal(ceilToPriceEnding(50), 54.95);
    assert.equal(ceilToPriceEnding(54.95), 54.95);
    assert.equal(ceilToPriceEnding(54.96), 59.95);
    for (const rule of [ber, margem, ambas]) {
      for (let cost = 1; cost < 120; cost += 0.37) {
        const price = priceByRule([p(20, cost)], 5, rule, "EUR")!;
        assert.ok(checkPoints([p(price, cost)], 5, rule, "EUR", null)!.ok, `${rule.mode} ${cost} ${price}`);
        if (price > 4.95) {
          const lower = checkPoints([p(price - 5, cost)], 5, rule, "EUR", null)!;
          // A duas casas, o BER do ecrã pode arredondar para o limite.
          assert.ok(!lower.ok || Math.abs((lower.ber ?? 0) - rule.ber) < 0.005, `há um preço mais baixo: ${cost}`);
        }
      }
    }
  });

  it("a lista a rever inclui o próprio limite, sem a exceção dos 3 primeiros", () => {
    const at = (price: number, cost: number) => {
      const c = checkPoints([p(price, cost)], 5, ambas, "EUR", null)!;
      return [c.highBer, c.lowMargin, c.ok];
    };
    assert.deepEqual(at(59.5, 19.5), [true, true, true]); // BER 1,70 e margem 35 € certos
    assert.deepEqual(at(60, 20), [true, true, false]); // BER 1,71
    assert.deepEqual(at(20, 18), [true, true, false]);
    assert.deepEqual(at(100, 20), [false, false, true]);
  });

  it("dá um preço por botão, e o BER escrito em cima junta-se aos de sempre", () => {
    const points = [p(74.95, 35)];
    assert.deepEqual(priceOptions(points, 5, ambas, "EUR"), [
      { label: "BER 1,6", price: 109.95, ok: false },
      { label: "BER 1,7", price: 99.95, ok: false },
      { label: "Margem 35 €", price: 79.95, ok: false },
    ]);
    const labels = (ber: number, marginEur: number) => priceOptions(points, 5, { ...ambas, ber, marginEur }, "EUR").map((o) => o.label);
    assert.deepEqual(labels(1.5, 40), ["BER 1,5", "BER 1,6", "BER 1,7", "Margem 35 €", "Margem 40 €"]);
    // Um filtro mais largo (ver só os piores) não muda os preços sugeridos.
    assert.deepEqual(labels(2.01, 20), ["BER 1,6", "BER 1,7", "Margem 35 €"]);
    assert.deepEqual(priceOptions([p(90, 35)], 5, ambas, "EUR").map((o) => o.ok), [false, false, true]);
    assert.deepEqual(priceOptions([p(50, null)], 5, ambas, "EUR"), []);
  });

  it("diz qual das duas falha", () => {
    const c = checkPoints([p(39.95, 10)], 5, ambas, "EUR", null)!;
    assert.deepEqual([c.okBer, c.okMargin, c.ok], [true, false, false]);
    assert.equal(c.margin, 24.95);
  });

  it("preço abaixo do custo não tem BER e não cumpre", () => {
    const c = checkPoints([p(20, 18)], 5, ber, "EUR", { feeRate: 0.05, agencyRate: 0.1 })!;
    assert.deepEqual([c.ber, c.roas, c.ok], [null, null, false]);
  });

  it("sem custo não avalia nem sugere", () => {
    assert.equal(checkPoints([p(50, null)], 5, ber, "EUR", null), null);
    assert.equal(priceByRule([p(50, null)], 5, ber, "EUR"), null);
  });

  it("a variante em pior situação decide", () => {
    const points = [p(60, 10), p(70, 40)];
    const price = priceByRule(points, 5, ambas, "EUR")!;
    assert.ok(checkPoints(reprice(points, price), 5, ambas, "EUR", null)!.ok);
    assert.equal(checkPoints(points, 5, ambas, "EUR", null)!.margin, 25);
  });

  it("converte a margem para libras com o câmbio fixo", () => {
    assert.equal(eurToStore(35, "GBP"), 29.75);
    near(minPriceForRule(20, 0, margem, "GBP"), 49.75);
  });

  it("recusa regras sem sentido", () => {
    assert.equal(isValidRule({ ...ber, ber: 1 }), false);
    assert.equal(isValidRule({ ...ber, ber: NaN }), false);
    assert.equal(isValidRule({ ...margem, marginEur: -1 }), false);
    assert.equal(isValidRule({ ...margem, ber: NaN }), true);
  });
});

describe("ROAS mínimo de um preço", () => {
  it("junta taxas de pagamento e agência ao BER", () => {
    // BER 2: 1 ÷ (1/2 − 5%) × 1,10
    near(breakEvenRoas(100, 45, 5, { feeRate: 0.05, agencyRate: 0.1 }), 1.1 / 0.45);
    near(breakEvenRoas(100, 45, 5, { feeRate: 0, agencyRate: 0 }), 2);
  });

  it("o preço sugerido segue o BER arredondado que se vê no ecrã", () => {
    // 84,95 ÷ 49,95 = 1,7007, que se mostra e se aceita como 1,70.
    const points = [{ price: 59.95, cost: 30, compareAt: null }];
    const rule = { mode: "ber", ber: 1.7, marginEur: 35 } as const;
    assert.equal(priceByRule(points, 5, rule, "EUR"), 84.95);
    assert.equal(checkPoints(reprice(points, 84.95), 5, rule, "EUR", null)!.ok, true);
  });

  it("o ROAS mínimo usa a taxa UE repartida e o BER a inteira", () => {
    const check = checkPoints([{ price: 100, cost: 45, compareAt: null }], 5, { mode: "ber", ber: 1.7, marginEur: 35 }, "EUR", {
      feeRate: 0,
      agencyRate: 0,
      euFee: 0,
    })!;
    near(check.ber, 2);
    near(check.roas, 100 / 55);
  });
});

describe("preços novos", () => {
  it("mantém a diferença entre variantes e o preço de comparação", () => {
    const out = reprice([p(50, 10, 100), p(60, 10, null)], 59.95);
    assert.deepEqual(out.map((v) => [v.price, v.compareAt]), [[59.95, 100], [69.95, null]]);
  });

  it("não aplica um preço igual ou acima do de comparação", () => {
    assert.match(refusePrice([p(50, 10, 59.95)], 59.95, 5)!, /preço riscado/);
    assert.match(refusePrice([p(50, 10, 99.95), p(60, 10, 64.95)], 54.95, 5)!, /preço riscado/);
    assert.equal(refusePrice([p(50, 10, 64.95)], 59.95, 5), null);
  });

  it("trava enganos e preços abaixo do custo", () => {
    assert.match(refusePrice([p(59.95, 20)], 599.5, 5)!, /demasiado grande/);
    assert.match(refusePrice([p(59.95, 20)], 24.95, 5)!, /não cobre/);
    assert.equal(refusePrice([p(59.95, 20)], 64.95, 5), null);
  });
});
