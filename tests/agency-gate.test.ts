import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { gate, type GateInput } from "@/lib/agency/gate-core";

const ok: GateInput = {
  writesOn: true, mode: "approve", state: "scale_on", suspended: false, breakeven: 2, campaignCap: 50, storeCap: 100,
  action: "raise", byState: false, before: 20, after: 26, decidedOn: "2026-06-20", today: "2026-06-20", approved: true,
  live: { status: "ENABLED", budget: 20, sharedBudget: false }, otherBudgets: 30,
};
const no = (o: Partial<GateInput>) => assert.ok(gate({ ...ok, ...o }), JSON.stringify(o));
const yes = (o: Partial<GateInput> = {}) => assert.equal(gate({ ...ok, ...o }), null, JSON.stringify(o));

describe("porta antes de alterar o Google", () => {
  it("deixa passar só com tudo certo", () => yes());
  it("interruptor geral, forma de trabalhar, suspensão e aprovação", () => {
    no({ writesOn: false });
    no({ mode: "off" });
    no({ mode: "simulate" });
    no({ suspended: true });
    no({ approved: false });
    yes({ mode: "auto", approved: false });
    no({ mode: "auto", approved: false, action: "launch", live: null, before: null, after: 20 });
  });
  it("uma aprovação de ontem não vale hoje", () => no({ decidedOn: "2026-06-19" }));
  it("o estado da loja conta na hora, não quando se propôs", () => {
    no({ state: "maintain" });
    no({ state: "pause" });
    no({ action: "launch", live: null, before: null, after: 20, state: "restricted" });
    yes({ action: "launch", live: null, before: null, after: 20, state: "maintain" });
    no({ action: "pause", byState: true, state: "scale_on" });
    yes({ action: "pause", byState: true, state: "pause" });
    no({ action: "cut", after: 16, state: "restricted" });
  });
  it("se alguém mexeu na campanha, não altera", () => {
    no({ live: { status: "ENABLED", budget: 26, sharedBudget: false } });
    no({ live: { status: "PAUSED", budget: 20, sharedBudget: false } });
    no({ live: null });
    no({ live: { status: "ENABLED", budget: 20, sharedBudget: true } });
  });
  it("tetos obrigatórios para gastar mais, e não para gastar menos", () => {
    no({ campaignCap: null });
    no({ storeCap: null });
    no({ after: 51 });
    no({ otherBudgets: 75 });
    yes({ otherBudgets: 74 });
    yes({ action: "cut", after: 16, campaignCap: null, storeCap: null });
    yes({ action: "pause", campaignCap: null, storeCap: null });
  });
  it("retomar conta para os tetos", () => {
    const paused = { status: "PAUSED", budget: 20, sharedBudget: false };
    yes({ action: "resume", after: 20, live: paused });
    no({ action: "resume", after: 20, live: paused, otherBudgets: 90 });
  });
  it("um corte nunca pode subir", () => no({ action: "cut", after: 30 }));
});
