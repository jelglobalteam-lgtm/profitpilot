import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { approvalProblem, imageWarning, rejectProblem } from "@/lib/radar/decision-core";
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
