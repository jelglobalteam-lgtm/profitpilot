import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { assetSrc, fileVersion, isNotSquare, needsReview, publishedLast } from "@/lib/collection-build/creatives";
import { collectionInProductLink, collectionTagRule } from "@/lib/collection-build/source-links";

describe("montagem: criativos", () => {
  it("as pastas publicadas ficam no fim, sem mexer no resto da ordem", () => {
    const rows = [
      { id: "a", pub: true },
      { id: "b", pub: false },
      { id: "c", pub: true },
      { id: "d", pub: false },
    ];
    assert.deepEqual(publishedLast(rows, (r) => r.pub).map((r) => r.id), ["b", "d", "a", "c"]);
  });

  it("só está por avaliar com imagens por decidir, sem OK e sem estar publicada", () => {
    const base = { candidates: 3, creativesOk: false, published: false };
    assert.equal(needsReview(base), true);
    assert.equal(needsReview({ ...base, candidates: 0 }), false);
    assert.equal(needsReview({ ...base, creativesOk: true }), false);
    assert.equal(needsReview({ ...base, published: true }), false);
  });

  it("o endereço da imagem muda quando o ficheiro é substituído", () => {
    assert.equal(fileVersion("gid://shopify/MediaImage/123"), "123");
    assert.equal(fileVersion("outro"), "");
    const a = { id: "x", version: "123" };
    assert.equal(assetSrc(a, 400), "/api/collection-builds/assets/x?w=400&v=123");
    assert.notEqual(assetSrc(a, 400), assetSrc({ ...a, version: "124" }, 400));
    assert.equal(assetSrc({ id: "x", version: "" }), "/api/collection-builds/assets/x");
  });

  it("não 1:1 tem 1% de tolerância e ignora imagens sem medidas", () => {
    assert.equal(isNotSquare({ width: 1000, height: 1005 }), false);
    assert.equal(isNotSquare({ width: 1000, height: 1250 }), true);
    assert.equal(isNotSquare({ width: 0, height: 0 }), false);
  });
});

describe("montagem: link de produto na coleção própria", () => {
  it("usa a coleção que vem no link do produto", () => {
    assert.equal(collectionInProductLink("https://loja.com/en/collections/Casacos/products/milano?x=1"), "casacos");
    assert.equal(collectionInProductLink("https://loja.com/products/milano"), "");
  });

  it("só aceita coleções automáticas por etiqueta", () => {
    const tag = { column: "TAG", relation: "EQUALS", condition: "AC001" };
    const price = { column: "VARIANT_PRICE", relation: "GREATER_THAN", condition: "10" };
    assert.equal(collectionTagRule({ appliedDisjunctively: false, rules: [tag] }), "AC001");
    assert.equal(collectionTagRule({ appliedDisjunctively: true, rules: [price, tag] }), "AC001");
    assert.equal(collectionTagRule({ appliedDisjunctively: false, rules: [price, tag] }), "");
    assert.equal(collectionTagRule({ appliedDisjunctively: false, rules: [price] }), "");
    assert.equal(collectionTagRule(null), "");
  });
});
