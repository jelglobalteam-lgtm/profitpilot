import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { activityText, isDue, measure, windowOf, type SalesReading, type SpendReading } from "@/lib/collection-flow/results-core";
import { AGENT_TOOLS } from "@/lib/agents/core";
import { outboxRoutine, routineOf } from "@/lib/automations-core";

const at = new Date("2027-01-20T09:00:00Z");
const sales: SalesReading = { units: 10, revenue: 500, margin: 300, missingCostUnits: 0, complete: true };
const ads: SpendReading = { campaigns: 1, spend: 180, fee: 20, shared: false, complete: true };
const live = "2027-01-10";

describe("janelas", () => {
  it("7 e 14 dias inteiros, a contar do dia em que ficou no ar", () => {
    assert.deepEqual(windowOf(live, 7), { from: "2027-01-10", to: "2027-01-16" });
    assert.deepEqual(windowOf(live, 14), { from: "2027-01-10", to: "2027-01-23" });
    assert.deepEqual(windowOf("2027-02-25", 7), { from: "2027-02-25", to: "2027-03-03" });
  });
  it("só mede depois de o último dia fechar", () => {
    assert.ok(!isDue(live, 7, "2027-01-16"));
    assert.ok(isDue(live, 7, "2027-01-17"));
    assert.ok(!isDue(live, 14, "2027-01-23"));
  });
});

describe("contas", () => {
  it("lucro depois de anúncios e da comissão", () => {
    const r = measure(live, 7, "2027-01-17", sales, ads, at);
    assert.deepEqual([r.revenue, r.spend, r.profit, r.roas, r.missing, r.final], [500, 200, 100, 2.5, [], true]);
  });
  it("zero vendas é zero e não «em falta»", () => {
    const r = measure(live, 7, "2027-01-17", { ...sales, units: 0, revenue: 0, margin: 0 }, ads, at);
    assert.deepEqual([r.revenue, r.profit, r.roas, r.missing], [0, -200, 0, []]);
  });
  it("o que falta fica null, com o motivo", () => {
    const cost = measure(live, 7, "2027-01-17", { ...sales, missingCostUnits: 2 }, ads, at);
    assert.deepEqual([cost.revenue, cost.spend, cost.profit, cost.missing, cost.final], [500, 200, null, ["custo"], false]);
    const none = measure(live, 7, "2027-01-17", sales, { ...ads, campaigns: 0, spend: 0, fee: 0, complete: false }, at);
    assert.deepEqual([none.spend, none.profit, none.roas, none.missing], [null, null, null, ["gasto"]]);
    const shared = measure(live, 7, "2027-01-17", sales, { ...ads, shared: true, complete: false }, at);
    assert.deepEqual([shared.spend, shared.missing], [null, ["gasto_partilhado", "gasto_dias"]]);
    for (const s of [null, { ...sales, complete: false }]) {
      const r = measure(live, 7, "2027-01-17", s, ads, at);
      assert.deepEqual([r.units, r.revenue, r.profit, r.roas, r.missing], [null, null, null, null, ["vendas"]]);
    }
  });
  it("insiste 3 dias e depois fecha com o que há", () => {
    const s = { ...sales, missingCostUnits: 1 };
    assert.equal(measure(live, 7, "2027-01-19", s, ads, at).final, false);
    assert.equal(measure(live, 7, "2027-01-20", s, ads, at).final, true);
  });
});

describe("resumo diário", () => {
  const empty = { approved: [], rejected: 0, published: [], sent: [] };
  it("sem movimento não há mensagem", () => assert.equal(activityText(empty, "x"), null));
  it("diz o quê e quem, e corta listas longas", () => {
    const t = activityText({ ...empty, approved: Array.from({ length: 10 }, (_, i) => ({ by: "Ana", title: `Peça ${i}` })), rejected: 2, sent: [{ by: "Ana", title: "Casacos\ncompridos" }] }, "https://app.example/m")!;
    assert.match(t, /Aprovadas: 10/);
    assert.match(t, /e mais 2/);
    assert.match(t, /Rejeitadas: 2/);
    assert.match(t, /Casacos compridos \(Ana\)/);
    assert.doesNotMatch(t, /Publicadas/);
  });
  it("tem rotina própria", () => {
    assert.equal(outboxRoutine("equipa", "resumo"), "resumo_colecoes");
    assert.ok(routineOf("resumo_colecoes") && routineOf("resultados"));
  });
});

it("as conclusões são do acesso das cotações e resultados", () => {
  assert.deepEqual(AGENT_TOOLS.filter((t) => t.name.startsWith("results_")).map((t) => [t.name, t.scope, t.writes]), [["results_pending", "cotacoes", false], ["results_conclude", "cotacoes", true]]);
});
