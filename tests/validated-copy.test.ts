import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { cleanDescription, cleanTitle, dropSizeCharts, foreignSizes, mentionsBrand, sourceBrands, unwantedText, validatedCopy } from "@/lib/collection-build/validated-copy";
import { unsafeHtml } from "@/lib/collection-flow/publish-core";

const IT = { currency: "EUR", lang: "it" };
const UK = { currency: "GBP", lang: "en" };
const source = (descriptionHtml: string, title = "Vestito Chiara") => ({ title, descriptionHtml, productType: "Vestiti", options: [{ name: "Taglia", values: ["S", "M"] }] });

describe("nome da loja de origem", () => {
  it("vem do domínio e do nome da loja", () => {
    assert.deepEqual(sourceBrands("www.lojaexemplo.com", "Loja Exemplo"), ["lojaexemplo"]);
    assert.deepEqual(sourceBrands("lojaexemplo.co.uk"), ["lojaexemplo"]);
    assert.deepEqual(sourceBrands("loja-exemplo.myshopify.com", "Maison Teste"), ["lojaexemplo", "maisonteste"]);
  });
  it("encontra-o junto, separado ou com acento, mas só como palavra inteira", () => {
    for (const t of ["da LojaExemplo.", "da Loja Exemplo!", "LOJA-EXEMPLO's", "Lojá Exemplo"]) assert.equal(mentionsBrand(t, ["lojaexemplo"]), true, t);
    assert.equal(mentionsBrand("tecido lunar", ["luna"]), false);
  });
  it("sai do fim do título", () => {
    assert.equal(cleanTitle("Vestito Chiara | Loja Exemplo", ["lojaexemplo"]), "Vestito Chiara");
    assert.equal(cleanTitle("Vestito Chiara | In lino", ["lojaexemplo"]), "Vestito Chiara | In lino");
    assert.equal(cleanTitle("Loja Exemplo", ["lojaexemplo"]), "Loja Exemplo");
  });
});

describe("tabelas de tamanhos", () => {
  it("em tabela, com ou sem título", () => {
    const r = dropSizeCharts("<p>Lino morbido.</p><h3>Size chart</h3><table><tr><td>S</td><td>88</td></tr><tr><td>M</td><td>92</td></tr></table>");
    assert.deepEqual(r, { html: "<p>Lino morbido.</p>", found: true });
  });
  it("linha a linha", () => {
    assert.equal(dropSizeCharts("<ul><li>S: busto 88 cm</li><li>M: busto 92 cm</li><li>Tasche laterali</li></ul>").html, "<ul><li>Tasche laterali</li></ul>");
    assert.equal(dropSizeCharts("<p>Bello<br>38 - 84 66 92<br>40 - 88 70 96</p>").html, "<p>Bello</p>");
  });
  it("não leva medidas, composição nem outras tabelas", () => {
    for (const h of ["<p>L: 120 cm</p>", "<p>95% cotone, 5% elastan</p>", "<p>La modella indossa la taglia S ed è alta 175 cm</p>", "<table><tr><td>Materiale</td><td>Lino</td></tr></table>"]) assert.deepEqual(dropSizeCharts(h), { html: h, found: false });
  });
  it("tamanhos com o país de outro mercado", () => {
    assert.deepEqual(foreignSizes(["US 6", "38 EU", "IT 42", "M"], IT), ["US 6"]);
    assert.deepEqual(foreignSizes(["EU 38", "UK 10", "UK 10 / EU 38", "UK 8 (S)"], UK), ["EU 38"]);
  });
});

describe("texto validado", () => {
  it("na mesma língua fica igual", () => {
    const html = "<p>Un vestito in <strong>lino</strong>.</p><ul><li>Tasche laterali</li></ul>";
    const r = validatedCopy(source(html), ["lojaexemplo"], IT, "it");
    assert.deepEqual(r.fix, []);
    assert.equal(r.copy.descriptionHtml, html);
    assert.equal(r.copy.title, "Vestito Chiara");
  });
  it("tira código, imagens e ligações sem mexer nas palavras", () => {
    const out = cleanDescription(`<style>p{}</style><p class="x" onclick="a()">Vedi <a href="https://exemplo.test">lino</a></p><img src=x onerror=a()><script>a()</script><p>&nbsp;</p>`);
    assert.equal(out, "<p>Vedi lino</p>");
    assert.equal(unsafeHtml(out), false);
  });
  it("noutra língua, ou com a loja no meio do texto, fica por tratar", () => {
    assert.match(validatedCopy(source("<p>Leinenkleid</p>"), [], IT, "de").fix.join(" "), /traduzir de «de» para «it»/);
    assert.match(validatedCopy(source("<p>Lino</p>"), [], IT, "").fix.join(" "), /não se sabe a língua/);
    assert.match(validatedCopy(source("<p>Creato da Loja Exemplo a mano</p>"), ["lojaexemplo"], IT, "it").fix.join(" "), /nome da loja/);
    assert.match(validatedCopy(source("<p>Spedizione gratuita in 3 giorni</p>"), [], IT, "it").fix.join(" "), /envio/);
    assert.match(validatedCopy(source(""), [], IT, "it").fix.join(" "), /não tem descrição/);
  });
  it("a conferência final apanha o que sobrar", () => {
    const base = { title: "Vestito", descriptionHtml: "<p>Lino</p>", seoTitle: "", seoDescription: "", options: [] };
    assert.deepEqual(unwantedText({ ...base, descriptionHtml: "<p>Lino</p><p>Spedizione express gratuita e sconti attivi.</p>" }, ["lojaexemplo"], IT), []);
    assert.match(unwantedText({ ...base, seoTitle: "Vestito | Loja Exemplo" }, ["lojaexemplo"], IT)[0], /nome da loja/);
    assert.match(unwantedText({ ...base, handle: "vestito-loja-exemplo" }, ["lojaexemplo"], IT)[0], /nome da loja/);
    assert.match(unwantedText({ ...base, descriptionHtml: "<p>info@exemplo.test</p>" }, [], IT)[0], /contactos/);
    assert.match(unwantedText({ ...base, options: [{ name: "Taglia", values: ["US 6"] }] }, [], IT)[0], /outro mercado/);
  });
});
