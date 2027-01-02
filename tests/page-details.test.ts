import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MIRROR_CSP, cleanShape, codeProblem, detailLabel, mirrorHtml, previewDoc, publicHttps, selectorOk } from "@/lib/page-details/core";
import { PICKER } from "@/lib/page-details/picker";
import { METHOD_RULES } from "@/lib/radar/core";

describe("copiar pormenores", () => {
  it("dá o nome ao bloco sem ninguém escrever", () => {
    assert.equal(detailLabel("shopify-block loox_reviews"), "Avaliações");
    assert.equal(detailLabel("size-chart"), "Tabela de tamanhos");
    assert.equal(detailLabel("abc"), "Bloco da página");
  });
  it("só abre lojas na internet", () => {
    assert.ok(publicHttps("https://loja.test.com/products/x"));
    for (const u of ["http://loja.com/", "https://127.0.0.1/", "https://[::1]/", "https://localhost/", "https://a.internal/", "https://loja.com:8080/", "https://u:p@loja.com/", "https://2130706433/", "x"]) assert.equal(publicHttps(u), null, u);
  });
  it("tira a publicidade, fixa os endereços e mete o marcador antes de tudo", () => {
    const h = mirrorHtml(`<html><head><base href="/x"><meta http-equiv="refresh" content="0"><script>fbq('track')</script><script src="/tema.js"></script></head><body>ok</body></html>`, `https://l.com/products/a?b=1&c="`, "PIC");
    assert.ok(!/fbq|http-equiv|href="\/x"/.test(h));
    assert.ok(h.includes('<head><base href="https://l.com/products/a?b=1&amp;c=&quot;"><script>PIC</script>') && h.includes("/tema.js"));
  });
  it("a página fica isolada da app", () => {
    assert.ok(MIRROR_CSP.startsWith("sandbox allow-scripts;") && !/allow-same-origin|allow-top|allow-popups/.test(MIRROR_CSP));
    assert.ok(!/<\/script/i.test(PICKER));
    assert.doesNotThrow(() => new Function(PICKER));
  });
  it("guarda a forma, e não o conteúdo da outra loja", () => {
    const s = cleanShape({ t: "div", c: 'a"><b', w: 390.4, h: -5, s: { color: "red", behavior: "x", backgroundColor: "url(x)" }, x: "Uma avaliação muito comprida de uma cliente", k: [{ t: "SCRIPT" }, { t: "p", x: "ok" }, 3] })!;
    assert.deepEqual(s, { t: "div", c: "ab", w: 390, h: 0, s: { color: "red" }, x: "Uma avaliação muito comp", k: [{ t: "p", x: "ok", w: undefined, h: undefined }] });
    assert.equal(cleanShape("x"), null);
    const wide = cleanShape({ t: "div", k: Array.from({ length: 30 }, () => ({ t: "div", k: Array.from({ length: 30 }, () => ({ t: "p" })) })) });
    assert.ok(JSON.stringify(wide).match(/"t"/g)!.length <= 120);
  });
  it("recusa código que corre, carrega ficheiros ou mexe no resto da página", () => {
    const ok = [`<div class="pp-r"><p class="pp-r__t">[texto]</p></div>`, `.pp-r{display:flex}@media(min-width:800px){.pp-r{gap:8px}}.pp-r p{margin:0}`];
    assert.equal(codeProblem(ok[0], ok[1]), null);
    for (const h of ["", "<script>1</script>", "<img src=x>", "<a href=x>", "<div onclick=x>", "<div/onclick=x>", "<svg onload=x>", "<iframe>", "{{ shop.name }}", "<style>"]) assert.ok(codeProblem(h, ok[1]), h);
    for (const c of ["body{color:red}", ".pp-r{a:b}p{margin:0}", "@import 'x'", ".pp-r{background:url(x)}", ".a{}</style><script>", "*{margin:0}"]) assert.ok(codeProblem(ok[0], c), c);
    assert.ok(previewDoc({ html: ok[0], css: ok[1] }).includes(ok[0]));
  });
  it("seletores só com o que um seletor tem", () => {
    assert.ok(selectorOk("#main>div:nth-of-type(2)"));
    for (const s of ["", "a{b}", "<b>", 3, "x".repeat(601)]) assert.equal(selectorOk(s), false);
  });
});

it("na estação oposta, um anúncio parado também conta", () => {
  assert.match(METHOD_RULES.estacao_oposta, /não precisam de estar ativos/);
});
