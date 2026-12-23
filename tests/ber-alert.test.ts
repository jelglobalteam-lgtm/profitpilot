import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { berAlertText, pickAlerts, type AlertProduct } from "../src/lib/ber-alert-core.ts";
import { outboxRoutine } from "../src/lib/automations-core.ts";

// Valores inventados.
const now = new Date("2026-03-10T08:30:00Z");
const product = (over: Partial<AlertProduct> & { price?: number; cost?: number | null; compareAt?: number | null } = {}): AlertProduct => {
  const { price = 60, cost = 30, compareAt = 200, ...rest } = over;
  return { storeId: "s1", storeName: "Loja Um", productId: "p1", title: "Casaco de teste", currency: "EUR", euFee: 5, points: [{ price, cost, compareAt }], active: true, topIn: [], ...rest };
};
const link = (id: string) => `https://exemplo.pt/${id}`;

describe("aviso de BER acima de 2", () => {
  it("só entram produtos ativos com BER acima de 2; sem custo contam à parte", () => {
    const { alerts, noCost } = pickAlerts(
      [
        product(), // 60 ÷ 25 = 2,40
        product({ productId: "limite", price: 70 }), // 70 ÷ 35 = 2,00
        product({ productId: "inativo", active: false }),
        product({ productId: "sem-custo", cost: null }),
        product({ productId: "prejuizo", price: 34 }),
      ],
      [],
      now,
    );
    assert.deepEqual(alerts.map((a) => a.productId), ["prejuizo", "p1"]);
    assert.equal(alerts[0]!.ber, null);
    assert.equal(noCost, 1);
  });

  it("não repete até o preço ou o custo mudar, ou passarem 7 dias", () => {
    const sent = (over = {}) => [{ storeId: "s1", productId: "p1", price: 60, cost: 30, at: new Date("2026-03-04T08:30:00Z"), ...over }];
    const n = (a: ReturnType<typeof sent>) => pickAlerts([product()], a, now).alerts.length;
    assert.equal(n(sent()), 0);
    assert.equal(n(sent({ price: 55 })), 1);
    assert.equal(n(sent({ cost: 29 })), 1);
    assert.equal(n(sent({ storeId: "s2" })), 1);
    assert.equal(n(sent({ at: new Date("2026-03-03T08:30:00Z") })), 1);
  });

  it("mensagem curta, com uma ligação por loja", () => {
    const { alerts, noCost } = pickAlerts(
      [product({ title: "Casaco de teste – Conforto e estilo" }), product({ storeId: "s2", storeName: "Loja Dois", currency: "GBP", euFee: 0, price: 50, compareAt: 65 }), product({ productId: "x", cost: null })],
      [],
      now,
    );
    assert.equal(
      berAlertText(alerts, noCost, link),
      [
        "Preços a rever: 2 produtos vendidos nos últimos 7 dias têm BER acima de 2.",
        "",
        "Loja Dois",
        "- Casaco de teste: está a 50,00 £, BER 2,50. Preço sugerido: 74,95 £. Antes, é preciso subir o preço riscado.",
        "Ver e mudar o preço: https://exemplo.pt/s2",
        "",
        "Loja Um",
        "- Casaco de teste: está a 60,00 €, BER 2,40. Preço sugerido: 84,95 €.",
        "Ver e mudar o preço: https://exemplo.pt/s1",
        "",
        "1 produto vendido não tem custo na Shopify e não se pode avaliar.",
        "",
        "Mude só o preço de venda; o preço riscado fica igual.",
      ].join("\n"),
    );
    assert.equal(berAlertText([], 3, link), null);
  });

  it("tem o seu próprio botão de parar", () => assert.equal(outboxRoutine("equipa", "ber"), "equipa_ber"));
});
