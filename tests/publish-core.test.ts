import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { atLeast, contentKey, floorPrice, pageOpened, publishProblems, unsafeHtml, type DraftContent, type DraftProduct } from "@/lib/collection-flow/publish-core";

const R = { currency: "EUR", feeEur: 3 };
const product = (o: Partial<DraftProduct> = {}): DraftProduct => ({
  id: "p1", title: "Casaco", handle: "casaco", descriptionHtml: "<p>Bom</p>", productType: "Casacos", seoTitle: "", seoDescription: "", template: "", tags: ["AC040"], status: "DRAFT",
  options: [{ name: "Taglia", values: ["M"] }], variants: [{ id: "v1", title: "M", price: 99.95, compareAt: 149.95 }], media: [{ id: "m1", ready: true }], costEur: 20, ...o,
});
const content = (...products: DraftProduct[]): DraftContent => ({ collection: { id: "c1", title: "Casacos", descriptionHtml: "" }, products });
const bad = (o: Partial<DraftProduct>) => publishProblems(content(product(o)), R, 1).join(" ");

describe("preço mínimo", () => {
  it("cumpre o BER e a margem ao mesmo tempo", () => {
    // Custo 10 + 3: a margem de 35 € manda (48). Custo 40 + 3: manda o BER 1,7 (104,43).
    assert.equal(floorPrice(10, R), 49.95);
    assert.equal(floorPrice(40, R), 104.95);
  });
  it("em libras, converte custo, taxa e margem", () => assert.equal(floorPrice(10, { currency: "GBP", feeEur: 0 }), 39.95));
  it("sobe o preço e larga o riscado que ficou abaixo", () => {
    assert.deepEqual(atLeast({ price: 39.95, compareAt: 45.95 }, 49.95), { price: 49.95, compareAt: null });
    assert.deepEqual(atLeast({ price: 39.95, compareAt: 79.95 }, 49.95), { price: 49.95, compareAt: 79.95 });
    assert.deepEqual(atLeast({ price: 59.95, compareAt: null }, 49.95), { price: 59.95, compareAt: null });
    assert.deepEqual(atLeast({ price: 1, compareAt: null }, null), { price: 1, compareAt: null });
  });
});

describe("o que bloqueia a publicação", () => {
  it("tudo certo não bloqueia", () => assert.deepEqual(publishProblems(content(product()), R, 1), []));
  it("sem custo aceite", () => assert.match(bad({ costEur: null }), /falta aceitar o custo/));
  it("preço abaixo do mínimo, mesmo só numa variante", () => {
    assert.match(bad({ variants: [{ id: "a", title: "M", price: 99.95, compareAt: null }, { id: "b", title: "L", price: 19.95, compareAt: null }] }), /19\.95 está abaixo do mínimo/);
  });
  it("restos da loja de origem, só nos produtos que de lá vieram", () => {
    const left = { title: "Casaco | Loja Exemplo", descriptionHtml: "<table><tr><th>Size</th><td>S</td></tr></table><p>Bom</p>" };
    assert.match(bad({ ...left, brands: ["lojaexemplo"] }), /nome da loja de origem.*tabela de tamanhos/);
    assert.equal(bad(left), "");
    const c = content(product({ brands: ["casacos"] }));
    assert.match(publishProblems(c, R, 1).join(" "), /nome ou a descrição da coleção/);
  });
  it("sem fotografias, ou por processar", () => {
    assert.match(bad({ media: [] }), /não tem fotografias/);
    assert.match(bad({ media: [{ id: "m", ready: false }] }), /por processar/);
  });
  it("sem texto, sem variantes, com riscado errado", () => {
    assert.match(bad({ descriptionHtml: " " }), /falta a descrição/);
    assert.match(bad({ variants: [] }), /sem preço/);
    assert.match(bad({ variants: [{ id: "a", title: "", price: 99.95, compareAt: 99.95 }] }), /riscado/);
  });
  it("produtos em falta e coleção em falta", () => {
    assert.match(publishProblems(content(product()), R, 3).join(" "), /Faltam 2 de 3/);
    assert.match(publishProblems({ collection: null, products: [] }, R, 0).join(" "), /coleção ainda não existe.*não há produtos/);
  });
  it("código na descrição", () => {
    for (const h of ["<script>x</script>", "<img src=x onerror=alert(1)>", '<a href="javascript:x">', "<iframe src=x>"]) assert.ok(unsafeHtml(h), h);
    assert.ok(!unsafeHtml("<p>Composizione: <b>lana</b> online = sì</p>"));
    assert.match(bad({ descriptionHtml: "<script>x</script>" }), /não é permitido/);
  });
});

describe("selo do conteúdo", () => {
  const key = (o: Partial<DraftProduct> = {}) => contentKey(content(product(o)), R);
  it("muda com preço, texto, imagem, etiqueta, custo ou produto", () => {
    const changes: Partial<DraftProduct>[] = [
      { variants: [{ id: "v1", title: "M", price: 94.95, compareAt: 149.95 }] }, { title: "Outro" }, { descriptionHtml: "<p>Mau</p>" }, { media: [{ id: "m2", ready: true }] }, { tags: [] }, { costEur: 21 }, { template: "x" },
    ];
    for (const c of changes) assert.notEqual(key(c), key(), JSON.stringify(c));
    assert.notEqual(contentKey(content(product(), product({ id: "p2" })), R), key());
  });
  it("não muda com o estado nem com a ordem", () => {
    assert.equal(key({ status: "ACTIVE" }), key());
    const a = product(), b = product({ id: "p2" });
    assert.equal(contentKey(content(a, b), R), contentKey(content(b, a), R));
  });
});

it("uma loja com palavra-passe não conta como página aberta", () => {
  assert.ok(pageOpened(200, "https://loja.example/collections/x"));
  assert.ok(!pageOpened(200, "https://loja.example/password"));
  assert.ok(!pageOpened(404, "https://loja.example/collections/x"));
});
