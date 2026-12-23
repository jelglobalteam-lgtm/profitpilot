import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  approvalCheck,
  compensationError,
  confirmationText,
  needsNegotiation,
  negotiatedBaseError,
  normalizeCompensationKind,
  outOfFunnel,
} from "@/lib/cs-compensation";

describe("compensationError", () => {
  it("aceita as percentagens do funil e, fora do funil, deixa a decisão à marca de negociada (03/12/2026)", () => {
    assert.equal(compensationError("reembolso_parcial", 20, "rivasylt-it"), null);
    assert.equal(compensationError("credito", 75, "rivasylt-de"), null);
    assert.equal(compensationError("cancelamento", 100, "alma-vicentina"), null);
    // Fora do funil não é erro de dados: passa a pedir a marca "negociada pelo Emanuel" (approvalCheck).
    assert.equal(compensationError("reembolso_parcial", 40, "rivasylt-it"), null);
    assert.ok(outOfFunnel("reembolso_parcial", 40));
    assert.ok(compensationError("cancelamento", 50, "rivasylt-it"));
    assert.ok(compensationError("reembolso_parcial", 0, "rivasylt-it"));
    assert.ok(compensationError("reembolso_parcial", 120, "rivasylt-it"));
  });
  it("aceita «reembolso» como reembolso_parcial e diz o tipo inválido", () => {
    assert.equal(normalizeCompensationKind("reembolso"), "reembolso_parcial");
    assert.equal(compensationError("reembolso", 40, "rivasylt-it"), null);
    assert.match(compensationError("reembolso_total", 100, "rivasylt-it") ?? "", /reembolso_total/);
  });
  it("nega crédito na Alma Vicentina e tipos desconhecidos", () => {
    assert.ok(compensationError("credito", 75, "alma-vicentina"));
    assert.ok(compensationError("reembolso_total", 100, "rivasylt-it"));
  });
});

describe("confirmationText", () => {
  it("pergunta se tem a certeza com tipo, percentagem e valor", () => {
    const t = confirmationText({ kind: "credito", percent: 75, amount: 44.96 }, "#1071");
    assert.match(t, /Tem a certeza/);
    assert.match(t, /crédito de loja de 75%/);
    assert.match(t, /#1071/);
  });
});

describe("compensação negociada pelo Emanuel", () => {
  const funnel = { kind: "reembolso_parcial", percent: 10, amount: 10, baseAmount: null };
  const off = { kind: "reembolso", percent: 40, amount: 40, baseAmount: 100 };
  const ok = (r: ReturnType<typeof approvalCheck>) => (r.error === null ? r : assert.fail(r.error));

  it("no funil não pede marca", () => {
    assert.equal(needsNegotiation(funnel), false);
    const r = ok(approvalCheck({ comp: funnel, store: "rivasylt-it", confirmed: true, negotiated: false, role: "owner", typedAmount: "10,00" }));
    assert.equal(r.negotiated, false);
  });
  it("só o proprietário confirma, e só a escrever o valor que está gravado", () => {
    const base = { comp: funnel, store: "rivasylt-it" as const, confirmed: true, negotiated: false, role: "owner", typedAmount: "10" };
    assert.equal(approvalCheck(base).error, null);
    assert.match(approvalCheck({ ...base, role: "editor" }).error ?? "", /Só o Emanuel/);
    for (const typedAmount of ["", "1", "10,50", "sim"]) assert.match(approvalCheck({ ...base, typedAmount }).error ?? "", /valor exato/);
  });
  it("fora do funil ou com base parcial exige a marca", () => {
    assert.equal(needsNegotiation(off), true);
    assert.equal(needsNegotiation({ kind: "reembolso_parcial", percent: 10, amount: 5, baseAmount: 50 }), true);
    const r = approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: false, role: "owner", typedAmount: "40" });
    assert.match(r.error ?? "", /Negociada por mim/);
  });
  it("só o proprietário dá a marca", () => {
    const r = approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: true, role: "admin", typedAmount: "40" });
    assert.match(r.error ?? "", /Só o Emanuel/);
  });
  it("com a marca do proprietário, aprova e grava o tipo certo", () => {
    const r = ok(approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: true, role: "owner", typedAmount: "40" }));
    assert.equal(r.kind, "reembolso_parcial");
    assert.equal(r.negotiated, true);
  });
  it("nunca acima da base nem com conta errada", () => {
    assert.ok(negotiatedBaseError({ kind: "reembolso_parcial", percent: 40, amount: 41, baseAmount: 100 }));
    assert.ok(negotiatedBaseError({ kind: "credito", percent: 100, amount: 120, baseAmount: 100 }));
    assert.ok(negotiatedBaseError({ kind: "reembolso_parcial", percent: 40, amount: 0, baseAmount: 0 }));
    assert.ok(negotiatedBaseError({ kind: "cancelamento", percent: 100, amount: 100, baseAmount: 100 }));
    assert.equal(negotiatedBaseError(off), null);
    const r = approvalCheck({ comp: { ...off, amount: 45 }, store: "rivasylt-it", confirmed: true, negotiated: true, role: "owner", typedAmount: "45" });
    assert.ok(r.error);
  });
  it("o texto de confirmação mostra a base negociada", () => {
    const t = confirmationText({ kind: "reembolso_parcial", percent: 40, amount: 40, baseAmount: 100, baseNote: "2 artigos" }, "#1000");
    assert.match(t, /40% de 100,00\s€ pagos por 2 artigos/);
  });
});
