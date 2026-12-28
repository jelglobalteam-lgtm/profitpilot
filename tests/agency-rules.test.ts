import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { closedWindow, decide, nextBudget, shiftDay, trackChange, type AgencyCampaign, type AgencyRulesInput } from "@/lib/agency/rules-core";
import { AGENCY_STATES, stateNeedsOwner } from "@/lib/agency/states";

const today = "2026-06-20";
/** Dias mais recentes primeiro: [gasto, vendas, valor]. */
const days = (...rows: [number, number, number][]) => rows.map(([spend, conversions, value], i) => ({ dateKey: shiftDay(today, -1 - i), spend, conversions, value }));
const same = (n: number, d: [number, number, number]) => days(...Array.from({ length: n }, () => d));
const campaign = (o: Partial<AgencyCampaign> = {}): AgencyCampaign => ({
  id: "1", name: "Teste", status: "ENABLED", budget: 20, sharedBudget: false, days: same(4, [20, 1, 80]), lastChange: { dateKey: shiftDay(today, -4), kind: "seen" }, pausedByState: false, ...o,
});
const run = (c: Partial<AgencyCampaign> = {}, o: Partial<AgencyRulesInput> = {}) =>
  decide({ state: "scale_on", suspended: false, today, breakeven: 2, startBudget: 20, campaignCap: null, storeCap: null, campaigns: [campaign(c)], ...o })[0];

describe("subir", () => {
  it("sobe 30% com ROAS, vendas e intervalo suficientes", () => {
    const v = run();
    assert.equal(v.action, "raise");
    assert.equal(v.after, 26);
  });
  it("a escada chega aos degraus conhecidos, ao cêntimo", () => {
    const steps = [20];
    for (let i = 0; i < 8; i++) steps.push(nextBudget(steps[i], 1.3));
    assert.deepEqual(steps, [20, 26, 33.8, 43.94, 57.12, 74.26, 96.54, 125.5, 163.15]);
  });
  it("limite exato: 15% acima do mínimo sobe, um cêntimo abaixo espera", () => {
    assert.equal(run({ days: same(4, [20, 1, 46]) }).action, "raise");
    assert.equal(run({ days: same(4, [20, 1, 45.9]) }).action, "hold");
  });
  it("um dia mau não trava, porque conta a janela de 3 dias", () => {
    assert.equal(run({ days: days([20, 0, 0], [20, 2, 120], [20, 1, 80], [20, 1, 80]) }).action, "raise");
  });
  it("uma só venda não chega", () => assert.equal(run({ days: days([20, 0, 0], [20, 1, 300], [20, 0, 0], [20, 0, 0]) }).action, "hold"));
  it("espera 2 dias desde a última mudança, seja de quem for", () => {
    assert.equal(run({ lastChange: { dateKey: shiftDay(today, -1), kind: "raise" } }).action, "hold");
    assert.equal(run({ lastChange: { dateKey: shiftDay(today, -2), kind: "raise" } }).action, "raise");
  });
  it("não sobe com a loja inteira abaixo do mínimo", () => {
    const bad = campaign({ id: "2", days: same(4, [200, 1, 100]) });
    assert.equal(decide({ state: "scale_on", suspended: false, today, breakeven: 2, startBudget: 20, campaignCap: null, storeCap: null, campaigns: [campaign(), bad] })[0].action, "hold");
  });
  it("respeita os tetos, e o da loja dá prioridade ao melhor ROAS", () => {
    assert.equal(run({}, { campaignCap: 25 }).action, "hold");
    const best = campaign({ id: "2", days: same(4, [20, 1, 100]) });
    const r = decide({ state: "scale_on", suspended: false, today, breakeven: 2, startBudget: 20, campaignCap: 50, storeCap: 46, campaigns: [campaign(), best] });
    assert.deepEqual(r.map((v) => v.action), ["hold", "raise"]);
  });
  it("um corte do mesmo dia abre espaço no teto da loja", () => {
    const weak = campaign({ id: "2", budget: 50, days: same(4, [10, 1, 15]) });
    const r = decide({ state: "scale_on", suspended: false, today, breakeven: 2, startBudget: 20, campaignCap: 90, storeCap: 70, campaigns: [campaign(), weak] });
    assert.deepEqual(r.map((v) => [v.action, v.after]), [["raise", 26], ["cut", 40]]);
  });
  it("o dia de hoje, a meio, não conta", () => {
    const withToday = [{ dateKey: today, spend: 500, conversions: 0, value: 0 }, ...same(4, [20, 1, 80])];
    assert.equal(run({ days: withToday }).action, "raise");
    assert.equal(closedWindow(withToday, today, 3).spend, 60);
  });
});

describe("cortar e pausar", () => {
  it("nos primeiros 3 dias não decide", () => assert.equal(run({ days: same(2, [20, 0, 0]) }).action, "hold"));
  it("sem vendas ao 4.º dia corta 20%", () => {
    const v = run({ days: same(3, [20, 0, 0]) });
    assert.deepEqual([v.action, v.after], ["cut", 16]);
  });
  it("se continua mal, o corte seguinte é de 30%, com 2 dias pelo meio", () => {
    const bad = { days: same(4, [30, 1, 40]), budget: 40 };
    assert.equal(run({ ...bad, lastChange: { dateKey: shiftDay(today, -1), kind: "cut" } }).action, "hold");
    assert.equal(run({ ...bad, lastChange: { dateKey: shiftDay(today, -2), kind: "cut" } }).after, 28);
  });
  it("logo abaixo do mínimo espera", () => assert.equal(run({ days: same(4, [20, 1, 37]) }).action, "hold"));
  it("pausa a partir do 5.º dia, com 4 orçamentos gastos e menos de metade do mínimo", () => {
    assert.equal(run({ days: same(5, [20, 0, 0]) }).action, "pause");
    assert.equal(run({ days: same(4, [20, 0, 0]) }).action, "cut");
    assert.equal(run({ days: same(5, [15, 0, 0]) }).action, "cut");
  });
  it("uma campanha antiga também se pausa quando deixa de vender", () => {
    assert.equal(run({ days: [...same(7, [40, 0, 0]), { dateKey: shiftDay(today, -20), spend: 100, conversions: 30, value: 5000 }] }).action, "pause");
  });
  it("não desce abaixo do mínimo do Google", () => {
    assert.equal(run({ budget: 6, days: same(4, [6, 0, 0]) }, { startBudget: 6 }).after, 5);
    assert.equal(run({ budget: 5, days: same(4, [5, 0, 0]) }, { startBudget: 5 }).action, "hold");
  });
});

describe("estado da loja", () => {
  it("Maintain corta, mas não sobe", () => {
    assert.equal(run({}, { state: "maintain" }).action, "hold");
    assert.equal(run({ days: same(4, [20, 0, 0]) }, { state: "maintain" }).action, "cut");
  });
  it("Restricted não decide nada, nem pausas", () => assert.equal(run({ days: same(7, [20, 0, 0]) }, { state: "restricted" }).action, "hold"));
  it("Pause e Kill pausam tudo, mesmo sem ROAS mínimo definido", () => {
    for (const state of ["pause", "kill"] as const) {
      const v = run({}, { state, breakeven: null });
      assert.deepEqual([v.action, v.byState], ["pause", true]);
    }
  });
  it("ao voltar, só retoma o que o estado pausou", () => {
    assert.equal(run({ status: "PAUSED", pausedByState: true }).action, "resume");
    assert.equal(run({ status: "PAUSED" }).action, "hold");
    assert.equal(run({ status: "PAUSED", pausedByState: true }, { state: "restricted" }).action, "hold");
  });
  it("conta suspensa: nenhuma decisão", () => assert.equal(run({}, { suspended: true }), undefined));
  it("sem ROAS mínimo, orçamento por ler ou partilhado: não mexe", () => {
    assert.equal(run({}, { breakeven: null }).action, "hold");
    assert.equal(run({ budget: null }).action, "hold");
    assert.equal(run({ sharedBudget: true }).action, "hold");
  });
  it("apertar é livre; abrir ou encerrar é do proprietário", () => {
    assert.equal(stateNeedsOwner("scale_on", "maintain"), false);
    assert.equal(stateNeedsOwner("scale_on", "pause"), false);
    assert.equal(stateNeedsOwner("pause", "scale_on"), true);
    assert.equal(stateNeedsOwner("scale_on", "kill"), true);
    for (const s of AGENCY_STATES) if (s !== "kill") assert.equal(stateNeedsOwner("kill", s), true);
  });
});

describe("mudanças de orçamento vistas", () => {
  const old = { dateKey: "2026-06-01", kind: "raise" as const };
  it("campanha nova conta como vista hoje", () => assert.deepEqual(trackChange(undefined, 20, today), { dateKey: today, kind: "seen" }));
  it("sem mudança, ou sem leitura, fica a anterior", () => {
    assert.equal(trackChange({ budget: 20, lastChange: old }, 20, today), old);
    assert.equal(trackChange({ budget: 20, lastChange: old }, null, today), old);
  });
  it("sobe e desce", () => {
    assert.equal(trackChange({ budget: 20, lastChange: old }, 26, today)?.kind, "raise");
    assert.equal(trackChange({ budget: 20, lastChange: old }, 16, today)?.kind, "cut");
  });
});
