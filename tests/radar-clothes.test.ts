import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { clothesFilter } from "@/lib/radar/clothes";
import type { RadarAd } from "@/lib/radar/core";

let n = 0;
const ad = (title: string, body = "", o: Partial<RadarAd> = {}): RadarAd => ({
  id: String(++n), pageId: String(n), pageName: "Loja Exemplo", country: "DE", start: "2026-06-01", stop: null, reach: 1000, title, body, domain: "loja.test", ...o,
});
const alone = (a: RadarAd) => clothesFilter([a])(a);

describe("radar: só roupa", () => {
  it("reconhece peças nas várias línguas, também em palavras compostas", () => {
    for (const t of ["Rollkragenpullover", "Wollmantel Damen", "MAGLIA IN JERSEY", "Cappotto lungo", "30+ Écharpes d'Hiver", "Chaqueta de paño", "Tuscan Dress", "Mocassino Classic", "Pilotenmütze", "Casaco de lã"])
      assert.equal(alone(ad(t)), true, t);
  });
  it("deixa de fora saúde, animais, joias e casa", () => {
    for (const t of ["Lies das, wenn du Brot liebst", "Leggi questo se hai il colesterolo alto", "La fontaine à eau pour chat", "Collane artigianali", "Copri divano elastico", "Titanium pans"])
      assert.equal(alone(ad(t)), false, t);
  });
  it("roupa para cães e moldes de tricô não contam", () => {
    assert.equal(alone(ad("Hoodie for your dog")), false);
    assert.equal(alone(ad("Modelli gratuiti: pantaloncini")), false);
  });
  it("uma palavra dentro de outra não engana", () => assert.equal(alone(ad("Stoppen Sie den Laptop", "Capitolo primo")), false));
  it("uma peça a meio de uma história longa não conta", () => assert.equal(alone(ad("Lisez ceci", `${"bla ".repeat(60)} sa veste et son manteau`)), false));
  it("um anúncio que não diz nada segue o resto da loja", () => {
    const shop = { pageId: "77" };
    const offer = ad("Compra 3 llévate 1 GRATIS", "", shop);
    assert.equal(clothesFilter([offer, ad("Chaqueta verde", "", shop), ad("Nuevo", "", shop)])(offer), true);
    assert.equal(clothesFilter([offer, ad("Chaqueta verde")])(offer), false);
    assert.equal(clothesFilter([offer, ad("Chaqueta verde", "", shop), ad("Para tu perro", "", shop)])(offer), false);
  });
  it("o mesmo anúncio lido em dois países conta uma vez na loja", () => {
    const shop = { pageId: "78" };
    const coat = ad("Abrigo", "", shop);
    const plain = ad("Oferta", "", shop);
    const rest = [1, 2, 3].map(() => ad("Oferta", "", shop));
    assert.equal(clothesFilter([coat, coat, coat, plain, ...rest])(plain), false);
  });
});
