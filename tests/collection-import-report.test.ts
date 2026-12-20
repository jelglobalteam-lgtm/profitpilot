import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  brandFromDomain,
  checkCollection,
  checkProduct,
  describeChanges,
  expectedPrice,
  hasHouseEnding,
  planMessage,
  reportMessage,
  type ImportReport,
  type LiveProduct,
} from "@/lib/collection-build/import-checks";
import { linksInText, nextTag, splitOwnLinks, tagInText } from "@/lib/collection-build/import-request";

const store = { name: "Loja UK", lang: "en", currency: "GBP", closing: "Free express delivery and active discounts.", channels: 4 };

const good: LiveProduct = {
  id: "P1",
  title: "Nina | Striped Jumper",
  status: "ACTIVE",
  vendor: "Loja UK",
  tags: ["10DESCONTO", "AC063", "JEL0001", "source-1"],
  descriptionHtml: "<p>Soft knit jumper.</p><p>Free express delivery and active discounts.</p>",
  seoTitle: "Nina Striped Jumper",
  options: [
    { name: "Colour", values: ["Blue"] },
    { name: "Size", values: ["UK 8 (S)", "UK 10 (M)"] },
  ],
  published: 4,
  media: 2,
  variants: [
    { price: 29.95, compareAt: 59.95, tracked: false, hasImage: true },
    { price: 29.95, compareAt: 59.95, tracked: false, hasImage: true },
  ],
};

const exp = { jel: "JEL0001", created: true, tags: ["AC063", "JEL0001"], price: 29.95, sourceDomain: "www.exemplo-moda.com" };

describe("importação: verificação de cada produto", () => {
  it("um produto feito pelas regras não tem avisos", () => {
    assert.deepEqual(checkProduct(good, store, exp), []);
  });

  it("apanha preço fora de x4,95/x9,95, riscado abaixo, stock controlado e etiquetas em falta", () => {
    const bad: LiveProduct = {
      ...good,
      tags: ["10DESCONTO"],
      variants: [{ price: 31.2, compareAt: 25, tracked: true, hasImage: true }],
    };
    const texts = checkProduct(bad, store, exp).map((c) => c.text).join(" | ");
    assert.match(texts, /etiquetas AC063, JEL0001/);
    assert.match(texts, /x4,95\/x9,95/);
    assert.match(texts, /preço riscado/);
    assert.match(texts, /stock controlado/);
  });

  it("na loja em libras os tamanhos têm de ser UK e as opções com o nome fixo", () => {
    const p: LiveProduct = { ...good, options: [{ name: "Color", values: ["Blue"] }, { name: "Size", values: ["S", "M"] }] };
    const texts = checkProduct(p, store, exp).map((c) => c.text).join(" | ");
    assert.match(texts, /«Color» devia chamar-se «Colour»/);
    assert.match(texts, /sem formato UK/);
  });

  it("o nome da loja de origem no texto é erro", () => {
    const p: LiveProduct = { ...good, descriptionHtml: `${good.descriptionHtml}<p>Exemplo Moda original</p>` };
    const c = checkProduct(p, store, exp).find((x) => /loja de origem/.test(x.text));
    assert.equal(c?.level, "erro");
  });

  it("produto que já existia só é avaliado nas etiquetas", () => {
    const p: LiveProduct = { ...good, status: "DRAFT", variants: [{ price: 31.2, compareAt: null, tracked: true, hasImage: false }] };
    assert.deepEqual(checkProduct(p, store, { ...exp, created: false }), []);
  });
});

describe("importação: coleção e preços", () => {
  it("falta de produtos e ordem trocada", () => {
    assert.deepEqual(checkCollection("L", ["a", "b", "c"], ["a", "b", "c", "x"]), []);
    const out = checkCollection("L", ["a", "b", "c"], ["b", "a"]);
    assert.equal(out.length, 2);
    assert.equal(out[0].level, "erro");
    assert.equal(out[1].level, "aviso");
  });

  it("terminações e preço esperado", () => {
    assert.equal(hasHouseEnding(29.95), true);
    assert.equal(hasHouseEnding(24.95), true);
    assert.equal(hasHouseEnding(29.9), false);
    assert.equal(expectedPrice(39.95, 0.85), 34.95);
    assert.equal(expectedPrice(0, 1), null);
    assert.equal(brandFromDomain("www.modnykatwarszawa.com"), "modnykatwarszawa");
  });
});

describe("importação: relatório", () => {
  const base = {
    at: "2026-12-20T22:00:00.000Z",
    tag: "AC063",
    collectionTag: "AC063",
    origin: { urls: ["https://exemplo.com/collections/x"], domains: ["exemplo.com"], currency: "PLN", title: "Swetry" },
    stores: [
      { id: "1", name: "Loja IT", currency: "EUR", lang: "it", base: true, rate: 0.23, collectionTitle: "Maglioni", collectionUrl: "https://it/collections/x", created: 2, tagged: 0, template: "" },
      { id: "2", name: "Loja UK", currency: "GBP", lang: "en", base: false, rate: 0.85, collectionTitle: "Jumpers", collectionUrl: "", created: 2, tagged: 0, template: "" },
    ],
    products: [
      { jel: "JEL1", sourceTitle: "A", sourcePrice: 100, created: true, image: "", stores: {} },
      { jel: "JEL2", sourceTitle: "B", sourcePrice: 100, created: false, image: "", stores: {} },
    ],
    checks: [{ level: "aviso" as const, store: "Loja UK", jel: "JEL1", text: "a descrição tem links." }],
    failed: [],
  };

  it("descreve as alterações com câmbio, tamanhos UK e coleção", () => {
    const changes = describeChanges(base).join("\n");
    assert.match(changes, /1 criado/);
    assert.match(changes, /1 já existia/);
    assert.match(changes, /PLN→EUR 0,23/);
    assert.match(changes, /EUR→GBP 0,85 \(Loja UK\)/);
    assert.match(changes, /Loja UK passam a formato UK/);
    assert.match(changes, /Coleção automática pela etiqueta AC063/);
  });

  it("a mensagem acaba com a pergunta de validação", () => {
    const r: ImportReport = {
      ...base,
      changes: describeChanges(base),
      counts: { products: 2, created: 1, existing: 1, errors: 0, warnings: 1 },
    };
    const msg = reportMessage(r, "https://app/operacao/montagem/1");
    assert.match(msg, /^Importação AC063: Swetry \(2 produtos\)\./);
    assert.match(msg, /Aviso, Loja UK JEL1: a descrição tem links\./);
    assert.match(msg, /As alterações estão bem feitas\? Quer mais alguma alteração\?$/);
  });
});

describe("importação: pedidos no WhatsApp", () => {
  it("tira os links de lojas da mensagem, sem repetidos nem pontuação", () => {
    const t = "Importa esta: https://loja.com/collections/casacos. E esta https://loja.com/collections/casacos?page=2 e https://google.com/x";
    assert.deepEqual(linksInText(t), ["https://loja.com/collections/casacos"]);
  });

  it("separa as nossas lojas das de origem", () => {
    const out = splitOwnLinks(["https://www.minha.it/collections/a", "https://outra.com/collections/b"], ["minha.it", "x.myshopify.com"]);
    assert.deepEqual(out, { sources: ["https://outra.com/collections/b"], own: ["https://www.minha.it/collections/a"] });
  });

  it("etiqueta escrita na mensagem e a seguinte AC", () => {
    assert.equal(tagInText("usa ZJ002 https://a.com/collections/AB123"), "ZJ002");
    assert.equal(tagInText("https://a.com/collections/x"), null);
    assert.equal(nextTag(["AC035", "AC035_3", "AC062", "AC0000", "ZX001"]), "AC063");
    assert.equal(nextTag([]), "AC001");
  });
});

describe("importação: resumo antes de importar", () => {
  it("diz lojas, etiqueta, câmbios, exemplo de preço, tamanhos e acaba com a pergunta", () => {
    const msg = planMessage({
      at: "2026-12-20T22:00:00.000Z",
      tag: "AC063",
      title: "Swetry",
      urls: ["https://exemplo.com/collections/x"],
      sourceCurrency: "PLN",
      products: 12,
      examples: [{ title: "Nina", sourcePrice: 159.95, prices: { b: 39.95, u: 34.95 } }],
      base: { id: "b", name: "Loja IT", currency: "EUR", lang: "it", rate: 0.23, ukSizes: false },
      others: [{ id: "u", name: "Loja UK", currency: "GBP", lang: "en", rate: 0.85, ukSizes: true }],
      note: "sem a Loja UK",
    });
    assert.match(msg, /^Antes de importar AC063: Swetry \(12 produtos\)\./);
    assert.match(msg, /Lojas: Loja IT \(base\), Loja UK\./);
    assert.match(msg, /PLN→EUR 0,23; EUR→GBP 0,85 \(Loja UK\)/);
    assert.match(msg, /Nina: 159,95 PLN → Loja IT 39,95 EUR · Loja UK 34,95 GBP/);
    assert.match(msg, /em Loja UK passam a UK/);
    assert.match(msg, /italiano, inglês/);
    assert.match(msg, /Ajuste pedido: sem a Loja UK/);
    assert.match(msg, /Falta alguma coisa ou quer ajustar algo antes de eu importar\?$/);
  });
});
