import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildFinalOrder } from "@/lib/collection-build/ordering";

const p = (domain: string, id: string) => ({
  key: `${domain}:${id}`,
  handle: id,
  title: id,
  imageUrl: "",
  price: 0,
});

describe("montagem de coleção: ordem final", () => {
  it("produtos individuais à frente, depois cada coleção pela ordem dos links", () => {
    const links = [
      { kind: "collection" as const, products: [p("a.com", "c1"), p("a.com", "c2")] },
      { kind: "product" as const, products: [p("b.com", "i1")] },
      { kind: "collection" as const, products: [p("c.com", "d1")] },
      { kind: "product" as const, products: [p("b.com", "i2")] },
    ];
    const matches = new Map([
      ["a.com:c1", "P-C1"],
      ["a.com:c2", "P-C2"],
      ["b.com:i1", "P-I1"],
      ["c.com:d1", "P-D1"],
      ["b.com:i2", "P-I2"],
    ]);
    const out = buildFinalOrder(links, matches);
    assert.deepEqual(out.order, ["P-I1", "P-I2", "P-C1", "P-C2", "P-D1"]);
    assert.deepEqual(out.unmatched, []);
  });
});

describe("montagem de coleção: produtos repetidos e por importar", () => {
  it("um produto que aparece como individual e na coleção fica só à frente", () => {
    const links = [
      { kind: "collection" as const, products: [p("a.com", "x"), p("a.com", "y")] },
      { kind: "product" as const, products: [p("a.com", "y")] },
    ];
    const matches = new Map([
      ["a.com:x", "P-X"],
      ["a.com:y", "P-Y"],
    ]);
    assert.deepEqual(buildFinalOrder(links, matches).order, ["P-Y", "P-X"]);
  });

  it("lista os produtos de origem ainda não importados e não os põe na ordem", () => {
    const links = [
      { kind: "collection" as const, products: [p("a.com", "x"), p("a.com", "z")] },
    ];
    const out = buildFinalOrder(links, new Map([["a.com:x", "P-X"]]));
    assert.deepEqual(out.order, ["P-X"]);
    assert.deepEqual(out.unmatched, ["a.com:z"]);
  });
});

import { cheapestFirstWarning } from "@/lib/collection-build/ordering";
import { convertPrice, roundToPriceEnding } from "@/lib/collection-build/pricing";

describe("montagem de coleção: aviso dos 3 mais baratos", () => {
  it("não avisa quando os 3 primeiros são os 3 preços mais baixos", () => {
    assert.equal(cheapestFirstWarning([34.95, 39.95, 34.95, 54.95, 44.95]), null);
  });

  it("avisa e indica as posições dos mais baratos que estão fora do topo", () => {
    const w = cheapestFirstWarning([39.95, 34.95, 54.95, 29.95, 64.95]);
    assert.deepEqual(w, { misplacedPositions: [4] });
  });

  it("com menos de 4 produtos não há aviso", () => {
    assert.equal(cheapestFirstWarning([59.95, 29.95, 39.95]), null);
  });
});

describe("montagem de coleção: preços por loja", () => {
  it("arredonda ao x4,95 ou x9,95 mais próximo", () => {
    assert.equal(roundToPriceEnding(51.56), 49.95);
    assert.equal(roundToPriceEnding(42.96), 44.95);
    assert.equal(roundToPriceEnding(52.5), 54.95);
    assert.equal(roundToPriceEnding(171.57), 169.95);
    assert.equal(roundToPriceEnding(1.2), 4.95);
  });

  it("converte EUR para GBP como no Serena (59,95 de 199,50)", () => {
    assert.deepEqual(convertPrice({ price: 59.95, compareAt: 199.5 }, 0.86), {
      price: 49.95,
      compareAt: 169.95,
    });
  });

  it("na mesma moeda mantém os preços tal como estão", () => {
    assert.deepEqual(convertPrice({ price: 59.95, compareAt: 199.5 }, 1), {
      price: 59.95,
      compareAt: 199.5,
    });
  });

  it("o preço de comparação nunca fica igual ou abaixo do preço", () => {
    const out = convertPrice({ price: 59.95, compareAt: 61 }, 0.86);
    assert.ok(out.compareAt === null || out.compareAt > out.price);
  });
});

import { toUkSize } from "@/lib/collection-build/uk-sizes";
import { formatJelCode, nextFreeJelCode, parseJelCode } from "@/lib/collection-build/jel-codes";
import { parseSourceLink } from "@/lib/collection-build/source-links";

describe("montagem de coleção: tamanhos UK da Marlow", () => {
  it("converte letras para o formato UK usado no Sophie", () => {
    assert.equal(toUkSize("S"), "UK 8 (S)");
    assert.equal(toUkSize("2XL"), "UK 16 (2XL)");
    assert.equal(toUkSize("XXL"), "UK 16 (2XL)");
    assert.equal(toUkSize("4XL"), "UK 20 (4XL)");
    assert.equal(toUkSize("xs"), "UK 6 (XS)");
  });

  it("deixa como está o que não é tamanho de letra ou já está em UK", () => {
    assert.equal(toUkSize("UK 10 (M)"), "UK 10 (M)");
    assert.equal(toUkSize("42"), "42");
    assert.equal(toUkSize("Taglia unica"), "Taglia unica");
  });
});

describe("montagem de coleção: código JEL", () => {
  it("lê e escreve o código com 4 dígitos", () => {
    assert.equal(parseJelCode("jel3515"), 3515);
    assert.equal(parseJelCode("AC035"), null);
    assert.equal(formatJelCode(42), "JEL0042");
  });

  it("salta códigos já usados em qualquer loja", async () => {
    const used = new Set(["JEL3515", "JEL3516"]);
    const codes = await nextFreeJelCode(3515, 2, async (c) => used.has(c));
    assert.deepEqual(codes, ["JEL3517", "JEL3518"]);
  });
});

describe("montagem de coleção: links de origem", () => {
  it("reconhece link de coleção", () => {
    assert.deepEqual(parseSourceLink("https://www.theaureaofficial.com/collections/loafers?page=2"), {
      kind: "collection",
      domain: "www.theaureaofficial.com",
      handle: "loafers",
    });
  });

  it("um produto dentro de uma coleção é um produto individual", () => {
    assert.deepEqual(parseSourceLink("richardandclarke.com/collections/coats/products/milano-coat"), {
      kind: "product",
      domain: "richardandclarke.com",
      handle: "milano-coat",
    });
  });

  it("recusa links que não são de coleção nem de produto", () => {
    assert.equal(parseSourceLink("https://loja.com/pages/about"), null);
    assert.equal(parseSourceLink("nada"), null);
  });
});

import { dHashFromGray, hammingHex } from "@/lib/collection-build/image-hash";
import { matchSourceProducts } from "@/lib/collection-build/matching";

describe("montagem de coleção: impressão digital da imagem", () => {
  it("imagens iguais têm distância 0 e a inversa tem distância máxima", () => {
    const grad = Uint8Array.from({ length: 72 }, (_, i) => (i % 9) * 20);
    const inv = Uint8Array.from(grad, (v) => 255 - v);
    const a = dHashFromGray(grad);
    assert.equal(a.length, 16);
    assert.equal(hammingHex(a, dHashFromGray(grad)), 0);
    assert.equal(hammingHex(a, dHashFromGray(inv)), 64);
  });
});

describe("montagem de coleção: correspondência com os produtos importados", () => {
  const src = (id: string, extra: Partial<{ handle: string; title: string; imageHash: string | null }> = {}) => ({
    key: `a.com:${id}`,
    sourceId: id,
    handle: extra.handle ?? `h-${id}`,
    title: extra.title ?? `T ${id}`,
    imageUrl: "",
    price: 10,
    imageHash: extra.imageHash ?? null,
  });
  const cand = (id: string, extra: Partial<{ handle: string; title: string; tags: string[]; imageHash: string | null }> = {}) => ({
    id,
    handle: extra.handle ?? `outro-${id}`,
    title: extra.title ?? `Outro ${id}`,
    tags: extra.tags ?? [],
    imageHash: extra.imageHash ?? null,
    price: 10,
  });

  it("liga pela etiqueta Source, pelo handle e pelo título", () => {
    const out = matchSourceProducts(
      [src("1"), src("2", { handle: "milano-coat" }), src("3", { title: "Roma Loafer" })],
      [cand("P1", { tags: ["Source-1"] }), cand("P2", { handle: "milano-coat" }), cand("P3", { title: "roma  loafer" })],
    );
    assert.deepEqual(out.get("a.com:1"), { productId: "P1", method: "source_tag" });
    assert.deepEqual(out.get("a.com:2"), { productId: "P2", method: "handle" });
    assert.deepEqual(out.get("a.com:3"), { productId: "P3", method: "title" });
  });

  it("quando o título e o handle mudaram, liga pela imagem mais parecida", () => {
    const out = matchSourceProducts(
      [src("1", { imageHash: "ffff0000ffff0000" }), src("2", { imageHash: "0000ffff0000ffff" })],
      [cand("PB", { imageHash: "0000ffff0000fffe" }), cand("PA", { imageHash: "ffff0000ffff0001" })],
    );
    assert.equal(out.get("a.com:1")?.productId, "PA");
    assert.equal(out.get("a.com:2")?.productId, "PB");
    assert.equal(out.get("a.com:1")?.method, "image");
  });

  it("não liga imagens demasiado diferentes nem usa um produto duas vezes", () => {
    const out = matchSourceProducts(
      [src("1", { imageHash: "ffffffffffffffff" }), src("2", { imageHash: "ffffffffffffffff" })],
      [cand("P", { imageHash: "fffffffffffffff0" }), cand("Q", { imageHash: "0000000000000000" })],
    );
    assert.equal(out.size, 1);
  });

  it("ignora uma etiqueta Source partilhada por vários produtos", () => {
    const out = matchSourceProducts(
      [src("9")],
      [cand("P1", { tags: ["Source-9"] }), cand("P2", { tags: ["source-9"] })],
    );
    assert.equal(out.size, 0);
  });
});
