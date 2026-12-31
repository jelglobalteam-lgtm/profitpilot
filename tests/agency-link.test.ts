import { it } from "node:test";
import assert from "node:assert/strict";
import { packageSeal, publicationSeal, sealOk } from "@/lib/collection-flow/seal";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const at = new Date("2027-01-10T12:00:00Z");
const p = { id: "1", buildId: "2", title: "t", url: "u", countries: ["IT"], headlines: ["h"], descriptions: ["d"], images: ["i"], tokenHash: "x", expiresAt: at, at, by: "b" };

it("o selo do pacote muda com cada campo", () => {
  const seal = packageSeal(p);
  assert.ok(sealOk(packageSeal({ ...p }), seal));
  for (const c of [{ title: "z" }, { url: "z" }, { countries: ["PT"] }, { headlines: [] }, { descriptions: ["z"] }, { images: ["z"] }, { tokenHash: "z" }, { expiresAt: new Date(0) }, { by: "z" }]) assert.ok(!sealOk(packageSeal({ ...p, ...c }), seal), JSON.stringify(c));
  assert.ok(!sealOk(seal, "") && !sealOk(seal, null));
});
it("o selo de uma publicação não serve noutra coleção nem com outro conteúdo", () => {
  const s = { id: "1", digest: "d", at, by: "b" };
  assert.ok(!sealOk(publicationSeal({ ...s, id: "2" }), publicationSeal(s)));
  assert.ok(!sealOk(publicationSeal({ ...s, digest: "e" }), publicationSeal(s)));
});
