import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { canApprove } from "@/lib/collection-approval";
import { normalizeStoreAccess } from "@/lib/store-access";

const a = "aaaaaaaaaaaaaaaaaaaaaaaa";
const b = "bbbbbbbbbbbbbbbbbbbbbbbb";

describe("aprovar coleções", () => {
  it("o proprietário aprova sempre", () => assert.equal(canApprove({ role: "owner", storeAccess: "all", collectionApproval: [] }, a), true));
  it("um administrador sem a permissão não aprova", () => {
    assert.equal(canApprove({ role: "admin", storeAccess: "all", collectionApproval: [] }), false);
    assert.equal(canApprove({ role: "admin", storeAccess: "all", collectionApproval: [] }, a), false);
  });
  it("só nas lojas escolhidas", () => {
    const u = { role: "editor", storeAccess: "all" as const, collectionApproval: [a] };
    assert.equal(canApprove(u), true);
    assert.equal(canApprove(u, a), true);
    assert.equal(canApprove(u, b), false);
  });
  it("perder o acesso à loja tira a aprovação", () => {
    assert.equal(canApprove({ role: "editor", storeAccess: [b], collectionApproval: "all" }, a), false);
    assert.equal(canApprove({ role: "editor", storeAccess: [b], collectionApproval: [a] }), false);
  });
  it("um valor estranho na base de dados não dá permissão", () => {
    for (const v of [undefined, null, true, "sim", {}]) assert.deepEqual(normalizeStoreAccess(v), []);
  });
});
