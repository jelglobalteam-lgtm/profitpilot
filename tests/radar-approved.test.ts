import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { approvedState } from "@/lib/radar/approved-core";

const b = { kind: "collection", approvalFlow: true, published: false, publishing: false, creativesOk: false, imported: false, running: false, waitingCopy: 0, drafts: 0 };

describe("coleções já aprovadas", () => {
  it("acabada de aprovar deixa fazer tudo", () => {
    assert.deepEqual(approvedState(b), { label: "Por importar", creativesProblem: null, importProblem: null });
  });
  it("publicada ou a publicar já não deixa mexer", () => {
    for (const x of [{ published: true }, { publishing: true }]) {
      const s = approvedState({ ...b, ...x });
      assert.ok(s.creativesProblem && s.importProblem);
    }
  });
  it("com os rascunhos a correr ou prontos não importa outra vez, mas deixa fazer criativos", () => {
    for (const x of [{ running: true }, { imported: true }]) {
      const s = approvedState({ ...b, ...x });
      assert.ok(s.importProblem);
      assert.equal(s.creativesProblem, null);
    }
  });
  it("à espera de textos deixa continuar", () => {
    const s = approvedState({ ...b, waitingCopy: 1, drafts: 2 });
    assert.match(s.label, /1 produto$/);
    assert.equal(s.importProblem, null);
  });
  it("uma página não se importa, e no processo à mão importa-se na Montagem", () => {
    assert.match(approvedState({ ...b, kind: "page" }).importProblem!, /página/);
    assert.match(approvedState({ ...b, approvalFlow: false }).importProblem!, /Montagem/);
  });
  it("criativos com OK não levam mais imagens; coleção apagada não deixa nada", () => {
    assert.match(approvedState({ ...b, creativesOk: true }).creativesProblem!, /Reabra/);
    assert.ok(approvedState(null).importProblem && approvedState(null).creativesProblem);
  });
});
