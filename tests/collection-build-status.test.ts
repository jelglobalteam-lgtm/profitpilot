import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildStatus, isCreativesOnly, productsDone } from "@/lib/collection-build/status";

const base = { sourceCount: 0, planCount: 0, applied: false, targets: [], creativesOk: false };

describe("montagem de coleção: estado", () => {
  it("sem links nem produtos é só criativos e não precisa de aplicar nada", () => {
    assert.equal(isCreativesOnly(base), true);
    assert.equal(productsDone(base), true);
  });

  it("só criativos fica pronta quando os criativos estão OK", () => {
    assert.equal(buildStatus(base), "progress");
    assert.equal(buildStatus({ ...base, creativesOk: true }), "done");
  });

  it("com links precisa da loja principal aplicada", () => {
    const withLinks = { ...base, sourceCount: 1, creativesOk: true };
    assert.equal(buildStatus(withLinks), "progress");
    assert.equal(buildStatus({ ...withLinks, applied: true }), "done");
  });

  it("com outras lojas precisa de todas aplicadas", () => {
    const b = { ...base, sourceCount: 2, planCount: 10, applied: true, creativesOk: true };
    assert.equal(buildStatus({ ...b, targets: [{ status: "applied" }, { status: "awaiting_translation" }] }), "progress");
    assert.equal(buildStatus({ ...b, targets: [{ status: "applied" }, { status: "applied" }] }), "done");
  });

  it("produtos aplicados mas criativos por aprovar continua em curso", () => {
    assert.equal(buildStatus({ ...base, sourceCount: 1, applied: true }), "progress");
  });
});
