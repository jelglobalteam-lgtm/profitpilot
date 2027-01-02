import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ruleChecks } from "@/lib/radar/core";
import { approvalProblem, imageWarning, rejectProblem, youngerThan } from "@/lib/radar/decision-core";
import { sealOk, suggestionSeal } from "@/lib/collection-flow/seal";

process.env.ENCRYPTION_KEY = "chave-inventada-so-para-testes";
const ok = { storeLink: "https://loja.test/products/casaco", image: { width: 600, height: 600 } };

describe("decidir uma sugestão", () => {
  it("sem imagem ou sem ligação não se aprova", () => {
    assert.match(approvalProblem({ ...ok, image: null }, "refazer", false)!, /imagem/);
    assert.match(approvalProblem({ ...ok, storeLink: "" }, "refazer", false)!, /ligação/);
    assert.match(approvalProblem({ ...ok, storeLink: "https://loja.test/" }, "refazer", false)!, /ligação/);
    assert.equal(approvalProblem(ok, "refazer", false), null);
  });
  it("tal como está pede segunda confirmação", () => {
    assert.match(approvalProblem(ok, "tal_como_esta", false)!, /outra marca/);
    assert.equal(approvalProblem(ok, "tal_como_esta", true), null);
  });
  it("avisa quando a imagem é pequena", () => {
    assert.match(imageWarning(ok.image)!, /600×600/);
    assert.equal(imageWarning({ width: 1200, height: 1200 }), null);
  });
  it("rejeitar exige motivo; «outro» exige texto", () => {
    assert.ok(rejectProblem("", ""));
    assert.ok(rejectProblem("constructor", ""));
    assert.ok(rejectProblem("outro", " "));
    assert.equal(rejectProblem("preco", ""), null);
  });
  it("o selo deixa de valer se mudar a imagem, a ligação ou quem aprovou", () => {
    const s = { id: "1", storeId: "2", storeLink: ok.storeLink, fileId: "f", mode: "refazer", at: new Date(0), by: "3" };
    const seal = suggestionSeal(s);
    assert.equal(sealOk(suggestionSeal(s), seal), true);
    for (const o of [{ fileId: "g" }, { storeLink: "https://x.test/products/y" }, { by: "4" }, { mode: "tal_como_esta" }]) assert.equal(sealOk(suggestionSeal({ ...s, ...o }), seal), false);
    assert.equal(sealOk(seal, ""), false);
  });
});

describe("as regras à vista", () => {
  const s = { source: "radar", method: "colecoes", spendEur: 15_511, reach: 1_551_100, perDay: 2760, days: 562, versions: 1, countries: ["DE", "ES"], visits: null };
  const filters = { minSpendEur: 500, minDays: 14, maxDays: 90, minVisits: 50_000 };
  it("mostra só as regras ligadas e diz qual não cumpre", () => {
    const r = ruleChecks(s, filters);
    assert.deepEqual(r.map((x) => [x.key, x.ok]), [["minSpendEur", true], ["minDays", true], ["maxDays", false]]);
    assert.match(r[2].rule, /máximo 90/);
  });
  it("no limite certo ainda cumpre", () => {
    assert.ok(ruleChecks({ ...s, spendEur: 500, days: 90 }, filters).every((x) => x.ok));
    assert.ok(ruleChecks({ ...s, days: 14 }, filters).every((x) => x.ok));
  });
  it("sem dados não cumpre", () => {
    const r = ruleChecks({ ...s, spendEur: null, days: 0 }, filters);
    assert.ok(r.every((x) => !x.ok && x.value === "sem dados"));
  });
  it("nas lojas que o assistente propôs só contam as visitas, e só quando o método as pede", () => {
    const shop = { ...s, source: "concorrente", spendEur: null, days: 0, visits: 60_000 };
    assert.deepEqual(ruleChecks({ ...shop, method: "trustpilot" }, filters).map((x) => [x.key, x.ok]), [["minVisits", true]]);
    assert.deepEqual(ruleChecks({ ...shop, method: "concorrente" }, filters), []);
  });
  it("menos de 40 dias deixa de fora os 40 e os que não têm data", () => {
    const rows = [0, 39, 40, 41].map((days) => ({ days }));
    assert.deepEqual(youngerThan(rows, 40), [{ days: 39 }]);
    assert.equal(youngerThan(rows, 0).length, 4);
  });
});
