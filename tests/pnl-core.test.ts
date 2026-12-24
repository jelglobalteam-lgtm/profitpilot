import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { addOrderToProducts, businessResult, EMPTY_PNL, pnlMarginPct, sumPnl, type ProductTotals } from "../src/lib/pnl-core.ts";
import { calcNetProfit } from "../src/lib/profit.ts";

const near = (a: number, b: number) => assert.ok(Math.abs(a - b) < 1e-9, `${a} != ${b}`);
const A = { ...EMPTY_PNL, revenue: 1000, cogs: 300, fees: 50, adSpend: 200, operatingExpenses: 100, chargebacks: 20, orders: 5 };
const a = { ...A, netProfit: calcNetProfit({ revenue: A.revenue, cogs: A.cogs, shipping: 0, fees: A.fees }, A.adSpend, A.operatingExpenses, A.chargebacks) };

describe("uma só conta de lucro", () => {
  it("o modo empresarial não desconta as despesas duas vezes", () => {
    assert.equal(a.netProfit, 330);
    const r = businessResult(a);
    assert.equal(r.result, 330);
    assert.equal(r.beforeExpenses, 430);
    assert.equal(r.beforeExpenses - r.expenses, r.result);
    assert.equal(r.marginPct, 33);
  });
  it("a soma das lojas mantém as despesas e os chargebacks no lucro", () => {
    const t = sumPnl([a, a]);
    assert.equal(t.netProfit, 660);
    assert.equal(t.operatingExpenses, 200);
    assert.equal(t.chargebacks, 40);
    assert.equal(t.orders, 10);
    assert.equal(sumPnl([]).netProfit, 0);
    assert.equal(pnlMarginPct(EMPTY_PNL), 0);
  });
});

describe("produtos por lucro", () => {
  const order = {
    lines: [
      { title: "Casaco", units: 1, revenue: 90, cost: 30 },
      { title: "Cinto", units: 2, revenue: 30, cost: 10 },
    ],
    revenueBase: 100, // com desconto e reembolso, menos do que a soma das linhas
    cogsBase: 44,
    fx: 1,
    feesBase: 4,
    euFeeBase: 6,
  };
  const sum = (m: Map<string, ProductTotals>, k: keyof ProductTotals) => [...m.values()].reduce((s, p) => s + p[k], 0);

  it("a soma dos produtos é o lucro da encomenda, com a taxa da UE", () => {
    const m = new Map<string, ProductTotals>();
    addOrderToProducts(m, order);
    near(sum(m, "revenue"), 100);
    near(sum(m, "profit"), 100 - 44 - 4 - 6);
  });
  it("a taxa da UE reparte-se pelos artigos", () => {
    const com = new Map<string, ProductTotals>();
    const sem = new Map<string, ProductTotals>();
    addOrderToProducts(com, order);
    addOrderToProducts(sem, { ...order, euFeeBase: 0 });
    near(sem.get("Casaco")!.profit - com.get("Casaco")!.profit, 2);
    near(sem.get("Cinto")!.profit - com.get("Cinto")!.profit, 4);
  });
  it("junta o mesmo produto de várias encomendas e aguenta uma encomenda sem preço nas linhas", () => {
    const m = new Map<string, ProductTotals>();
    addOrderToProducts(m, order);
    addOrderToProducts(m, order);
    assert.equal(m.get("Cinto")!.units, 4);
    const zero = new Map<string, ProductTotals>();
    addOrderToProducts(zero, { ...order, lines: order.lines.map((l) => ({ ...l, revenue: 0 })) });
    near(sum(zero, "profit"), 100 - 44 - 4 - 6);
  });
});

/** Os ecrãs mostram a conta de buildWorkspacePnl. Voltar a calcular o lucro à parte foi o que os fez divergir. */
describe("ninguém volta a calcular o lucro à parte", () => {
  for (const file of ["src/lib/alerts.ts", "src/lib/portfolio-metrics.ts", "src/components/financas/business-pnl-panel.tsx"]) {
    it(file, () => {
      const code = readFileSync(new URL(`../${file}`, import.meta.url), "utf8");
      assert.doesNotMatch(code, /calcNetProfit|netProfit\s*-/);
    });
  }
});
