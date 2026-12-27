import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { caseStep, trialResult, trialViews, type TrialRow } from "../src/lib/cs-auto-trial-core.ts";

const row = (x: Partial<TrialRow>): TrialRow => ({
  templateNumber: 7,
  orderNumber: "#1001",
  decidedAt: new Date("2026-12-27T12:00:00Z"),
  result: "igual",
  wouldSend: false,
  blocks: [],
  ...x,
});

describe("ensaio do envio automático", () => {
  it("só conta como igual a aprovação de um texto que ninguém mudou", () => {
    assert.equal(trialResult("aprovado", "approvedClean"), "igual");
    assert.equal(trialResult("aprovado", "approvedEdited"), "mudou");
    assert.equal(trialResult("aprovado", null), "mudou");
    assert.equal(trialResult("aprovado_com_edicao", "approvedEdited"), "mudou");
    assert.equal(trialResult("rejeitado", null), "rejeitou");
    assert.equal(trialResult("nao_responder", null), "sem_resposta");
    assert.equal(trialResult("escalado", null), "sem_resposta");
  });

  it("um motivo sobre o que o cliente escreveu conta no passo do cliente", () => {
    assert.equal(caseStep("o último email do cliente fala também de outro assunto."), "cliente");
    assert.equal(caseStep("o cliente ameaçou, contestou ou fez uma queixa."), "cliente");
    assert.equal(caseStep("não é claro que o último email peça uma devolução."), "cliente");
    assert.equal(caseStep("não se sabe a data do último email do cliente."), "caso");
    assert.equal(caseStep("o caso tem uma compensação."), "caso");
  });

  it("separa os erros do automático dos travões que fizeram falta e dos excessivos", () => {
    const v = trialViews([
      row({ wouldSend: true }),
      row({ wouldSend: true, orderNumber: "#1002", result: "rejeitou" }),
      row({ blocks: [{ step: "cliente", why: "a" }] }),
      row({ blocks: [{ step: "cliente", why: "a" }, { step: "cliente", why: "b" }] }),
      row({ blocks: [{ step: "texto", why: "c" }] }),
      row({ blocks: [{ step: "cliente", why: "a" }, { step: "texto", why: "c" }] }),
      row({ result: "mudou", blocks: [{ step: "cliente", why: "a" }] }),
      row({ templateNumber: 1 }),
    ]);
    assert.deepEqual(v.get(7), {
      total: 7,
      sentSame: 1,
      sentWrong: [{ orderNumber: "#1002", result: "rejeitou" }],
      heldSame: 4,
      heldRight: 1,
      onlyBlock: [{ step: "cliente", count: 2 }, { step: "texto", count: 1 }],
    });
    assert.equal(v.get(1)!.total, 1);
  });
});
