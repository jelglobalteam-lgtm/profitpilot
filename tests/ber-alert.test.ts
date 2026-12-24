import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { berAlertText, pickAlerts, type AlertProduct } from "../src/lib/ber-alert-core.ts";
import { outboxRoutine } from "../src/lib/automations-core.ts";

// Valores inventados.
const now = new Date("2026-03-10T08:30:00Z");
const product = (over: Partial<AlertProduct> & { price?: number; cost?: number | null; compareAt?: number | null } = {}): AlertProduct => {
  const { price = 60, cost = 30, compareAt = 200, ...rest } = over;
  return { storeId: "s1", storeName: "Loja Um", productId: "p1", currency: "EUR", euFee: 5, points: [{ price, cost, compareAt }], active: true, ...rest };
};
const link = (id: string) => `https://exemplo.pt/${id}`;

describe("aviso de BER acima de 2", () => {
  it("só entram produtos ativos, com custo e BER acima de 2", () => {
    const alerts = pickAlerts(
      [
        product(), // 60 ÷ 25 = 2,40
        product({ productId: "limite", price: 70 }), // 70 ÷ 35 = 2,00
        product({ productId: "por-pouco", price: 69.5 }), // 69,50 ÷ 34,50 = 2,01
        product({ productId: "inativo", active: false }),
        product({ productId: "sem-custo", cost: null }),
        product({ productId: "prejuizo", price: 34 }),
      ],
      [],
      now,
    );
    assert.deepEqual(alerts.map((a) => a.productId), ["p1", "por-pouco", "prejuizo"]);
  });

  it("não repete até o preço ou o custo mudar, ou passarem 7 dias", () => {
    const sent = (over = {}) => [{ storeId: "s1", productId: "p1", price: 60, cost: 30, at: new Date("2026-03-04T08:30:00Z"), ...over }];
    const n = (a: ReturnType<typeof sent>, products = [product()]) => pickAlerts(products, a, now).length;
    assert.equal(n(sent()), 0);
    assert.equal(n(sent({ price: 55 })), 1);
    assert.equal(n(sent({ cost: 29 })), 1);
    assert.equal(n(sent({ storeId: "s2" })), 1);
    assert.equal(n(sent({ at: new Date("2026-03-03T08:30:00Z") })), 1);
    // Com um produto novo, conta todos os que a página mostra.
    assert.equal(n(sent(), [product(), product({ productId: "novo" })]), 2);
  });

  it("mensagem só com o número de artigos e a ligação", () => {
    const one = pickAlerts([product()], [], now);
    assert.equal(berAlertText(one, link), "Preços a rever: 1 artigo com BER acima de 2 nos últimos 7 dias (Loja Um). Ver e ajustar: https://exemplo.pt/s1");
    const two = pickAlerts([product(), product({ productId: "p2" }), product({ storeId: "s2", storeName: "Loja Dois" })], [], now);
    assert.equal(
      berAlertText(two, link),
      [
        "Preços a rever, com BER acima de 2 nos últimos 7 dias:",
        "Loja Um, 2 artigos. Ver e ajustar: https://exemplo.pt/s1",
        "Loja Dois, 1 artigo. Ver e ajustar: https://exemplo.pt/s2",
      ].join("\n"),
    );
    assert.equal(berAlertText([], link), null);
  });

  it("tem o seu próprio botão de parar", () => assert.equal(outboxRoutine("equipa", "ber"), "equipa_ber"));
});
