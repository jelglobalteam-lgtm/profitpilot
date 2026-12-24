import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  approvalCheck,
  approvalLabel,
  compensationKey,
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
    const t = confirmationText({ kind: "credito", percent: 75, amount: 44.96 }, "#1001");
    assert.match(t, /Tem a certeza/);
    assert.match(t, /crédito de loja de 75%/);
    assert.match(t, /#1001/);
  });
});

describe("compensação negociada pelo Emanuel", () => {
  const funnel = { kind: "reembolso_parcial", percent: 10, amount: 10, baseAmount: null };
  const off = { kind: "reembolso", percent: 40, amount: 40, baseAmount: 100 };
  const ok = (r: ReturnType<typeof approvalCheck>) => (r.error === null ? r : assert.fail(r.error));

  it("no funil não pede marca", () => {
    assert.equal(needsNegotiation(funnel), false);
    const r = ok(approvalCheck({ comp: funnel, store: "rivasylt-it", confirmed: true, negotiated: false, role: "owner", seenAmount: "10,00", seenKey: compensationKey(funnel) }));
    assert.equal(r.negotiated, false);
  });
  it("só o proprietário confirma, e só com o valor que está gravado agora", () => {
    const base = { comp: funnel, store: "rivasylt-it" as const, confirmed: true, negotiated: false, role: "owner", seenAmount: "10", seenKey: compensationKey(funnel) };
    assert.equal(approvalCheck(base).error, null);
    assert.match(approvalCheck({ ...base, role: "editor" }).error ?? "", /Só o Emanuel/);
    for (const seenAmount of ["", "1", "10,50", "sim"]) assert.match(approvalCheck({ ...base, seenAmount }).error ?? "", /mudou para/);
  });
  it("fora do funil ou com base parcial exige a marca", () => {
    assert.equal(needsNegotiation(off), true);
    assert.equal(needsNegotiation({ kind: "reembolso_parcial", percent: 10, amount: 5, baseAmount: 50 }), true);
    const r = approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: false, role: "owner", seenAmount: "40", seenKey: compensationKey(off) });
    assert.match(r.error ?? "", /Negociada por mim/);
  });
  it("só o proprietário dá a marca", () => {
    const r = approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: true, role: "admin", seenAmount: "40", seenKey: compensationKey(off) });
    assert.match(r.error ?? "", /Só o Emanuel/);
  });
  it("com a marca do proprietário, aprova e grava o tipo certo", () => {
    const r = ok(approvalCheck({ comp: off, store: "rivasylt-it", confirmed: true, negotiated: true, role: "owner", seenAmount: "40", seenKey: compensationKey(off) }));
    assert.equal(r.kind, "reembolso_parcial");
    assert.equal(r.negotiated, true);
  });
  it("nunca acima da base nem com conta errada", () => {
    assert.ok(negotiatedBaseError({ kind: "reembolso_parcial", percent: 40, amount: 41, baseAmount: 100 }));
    assert.ok(negotiatedBaseError({ kind: "credito", percent: 100, amount: 120, baseAmount: 100 }));
    assert.ok(negotiatedBaseError({ kind: "reembolso_parcial", percent: 40, amount: 0, baseAmount: 0 }));
    assert.ok(negotiatedBaseError({ kind: "cancelamento", percent: 100, amount: 100, baseAmount: 100 }));
    assert.equal(negotiatedBaseError(off), null);
    const r = approvalCheck({ comp: { ...off, amount: 45 }, store: "rivasylt-it", confirmed: true, negotiated: true, role: "owner", seenAmount: "45", seenKey: compensationKey(off) });
    assert.ok(r.error);
  });
  it("o texto de confirmação mostra a base negociada", () => {
    const t = confirmationText({ kind: "reembolso_parcial", percent: 40, amount: 40, baseAmount: 100, baseNote: "2 artigos" }, "#1000");
    assert.match(t, /40% de 100,00\s€ pagos por 2 artigos/);
  });
});

describe("um toque: o que ele viu é o que se aprova", () => {
  const comp = { kind: "credito", percent: 50, amount: 50, baseAmount: null };
  const base = { comp, store: "rivasylt-it" as const, confirmed: true, negotiated: false, role: "owner", seenAmount: "50.00", seenKey: compensationKey(comp) };
  it("o mesmo valor com outro tipo, percentagem ou base não passa", () => {
    assert.equal(approvalCheck(base).error, null);
    for (const o of [{ kind: "reembolso" }, { kind: "cancelamento", percent: 100 }, { percent: 75 }, { baseAmount: 100 }])
      assert.match(approvalCheck({ ...base, comp: { ...comp, ...o } }).error ?? "", /mudou para/, JSON.stringify(o));
    assert.match(approvalCheck({ ...base, seenKey: "" }).error ?? "", /mudou para/);
  });
  it("«reembolso» e «reembolso_parcial» são o mesmo tipo", () => {
    const k = { kind: "reembolso", percent: 10, amount: 8.125, baseAmount: null };
    assert.equal(approvalCheck({ ...base, comp: k, seenAmount: k.amount.toFixed(2), seenKey: compensationKey({ ...k, kind: "reembolso_parcial" }) }).error, null);
  });
  it("o botão leva sempre o valor da compensação, com ou sem promessa na resposta", () => {
    for (const kind of ["credito", "reembolso_parcial", "cancelamento"])
      for (const promise of [undefined, null, 0, 7.5]) assert.match(approvalLabel("Aprovar", { kind, amount: 50 }, promise), /50,00 €/);
    assert.equal(approvalLabel("Aprovar", { kind: "reembolso_parcial", amount: 50 }, 7.5), "Aprovar e reembolsar 50,00 €, mais até 7,50 € de custo");
    assert.equal(approvalLabel("Aprovar", null, 0), "Aprovar sem custo para nós");
    assert.equal(approvalLabel("Aprovar", null, 7.5), "Aprovar até 7,50 €");
    assert.equal(approvalLabel("Aprovar", null), "Aprovar");
  });
});
