import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { MaterialError, adImageUrl, adStoreLink, downloadAdImage, readAdMaterial, toMaterial } from "@/lib/radar/material";
import { RADAR_DEFAULTS } from "@/lib/radar/core";

const KEY = "chave-inventada-para-teste";
const IMG = "https://scontent-a.xx.fbcdn.net/v/foto.jpg?oe=1";
const wait = async () => {};
const reply = (body: unknown, status = 200) => () => new Response(JSON.stringify(body), { status });
const fake = (...replies: Array<() => Response>) => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request, o?: RequestInit) => {
    urls.push(String(u));
    assert.equal(new Headers(o?.headers).get("x-api-key"), KEY);
    return replies[Math.min(urls.length, replies.length) - 1]();
  }) as typeof fetch;
  return { urls, deps: { fetch: f, wait } };
};
const ad = (snapshot: object, id: unknown = 123) => ({ success: true, adArchiveID: id, snapshot });
const fatal = (is: boolean, text: RegExp) => (e: unknown) => e instanceof MaterialError && e.fatal === is && text.test(e.message) && !e.message.includes(KEY);

describe("Material do anúncio", () => {
  it("o radar pede 14 dias", () => assert.equal(RADAR_DEFAULTS.filters.minDays, 14));

  it("lê a imagem e a ligação, sem pôr a chave no endereço", async () => {
    const f = fake(reply(ad({ images: [{ original_image_url: IMG }], link_url: "https://loja.example/products/casaco?utm_source=fb&variant=7&fbclid=x#a" })));
    assert.deepEqual(await readAdMaterial("123", KEY, f.deps), { imageUrl: IMG, storeLink: "https://loja.example/products/casaco?variant=7" });
    assert.equal(f.urls.length, 1);
    assert.ok(!f.urls[0].includes(KEY));
  });

  it("num carrossel usa os cartões", () => {
    const m = toMaterial({ snapshot: { images: [], link_url: "https://fb.com/canvas_doc/1", cards: [{ original_image_url: null, resized_image_url: IMG, link_url: "https://loja.example/collections/malhas" }] } });
    assert.deepEqual(m, { imageUrl: IMG, storeLink: "https://loja.example/collections/malhas" });
  });

  it("um anúncio sem nada que sirva devolve vazio", () => {
    assert.deepEqual(toMaterial({ snapshot: { images: null, cards: "x", link_url: 5 } }), { imageUrl: "", storeLink: "" });
    assert.deepEqual(toMaterial({}), { imageUrl: "", storeLink: "" });
  });

  it("desembrulha a ligação da Meta", () => assert.equal(adStoreLink(`https://l.facebook.com/l.php?u=${encodeURIComponent("https://loja.example/products/x")}`), "https://loja.example/products/x"));

  it("recusa ligações que não são de uma loja normal", () => {
    for (const u of [
      "http://loja.example/products/x", "https://127.0.0.1/products/x", "https://[::1]/products/x", "https://localhost/products/x", "https://servidor.internal/products/x",
      "https://loja.example:8443/products/x", "https://a:b@loja.example/products/x", "https://loja.example/", "https://www.facebook.com/pages/x", "https://loja.example/products/{{product.handle}}", "javascript:alert(1)", null,
    ]) assert.equal(adStoreLink(u), "", String(u));
  });

  it("só aceita imagens dos servidores da Meta", async () => {
    for (const u of ["https://fbcdn.net.mau.example/a.jpg", "https://maufbcdn.net/a.jpg", "http://x.fbcdn.net/a.jpg", "https://loja.example/a.jpg"]) assert.equal(adImageUrl(u), "", u);
    await assert.rejects(downloadAdImage("https://loja.example/a.jpg", { fetch: (async () => assert.fail("não devia pedir")) as unknown as typeof fetch }), fatal(false, /Meta/));
  });

  it("sem chave válida ou sem créditos pára tudo, sem repetir", async () => {
    for (const [status, text] of [[401, /chave/], [402, /créditos/]] as const) {
      const f = fake(reply({ success: false }, status));
      await assert.rejects(readAdMaterial("123", KEY, f.deps), fatal(true, text));
      assert.equal(f.urls.length, 1);
    }
  });

  it("repete uma vez uma falha passageira", async () => {
    const f = fake(reply({}, 503), reply(ad({ images: [{ original_image_url: IMG }] })));
    assert.equal((await readAdMaterial("123", KEY, f.deps)).imageUrl, IMG);
    const g = fake(reply({}, 500));
    await assert.rejects(readAdMaterial("123", KEY, g.deps), fatal(false, /não respondeu/));
    assert.equal(g.urls.length, 2);
  });

  it("não traz a imagem de outro anúncio nem de um que não existe", async () => {
    await assert.rejects(readAdMaterial("123", KEY, fake(reply(ad({ images: [] }, 999))).deps), fatal(false, /outro anúncio/));
    await assert.rejects(readAdMaterial("123", KEY, fake(reply({}, 404)).deps), fatal(false, /não foi encontrado/));
  });

  it("confere que o que descarrega é uma imagem", async () => {
    const send = (b: Uint8Array, status = 200) => ({ fetch: (async () => new Response(new Uint8Array(b), { status })) as unknown as typeof fetch });
    const jpg = new Uint8Array(16);
    jpg.set([0xff, 0xd8, 0xff]);
    assert.equal((await downloadAdImage(IMG, send(jpg))).length, 16);
    await assert.rejects(downloadAdImage(IMG, send(new TextEncoder().encode("<html>nada de imagem</html>"))), fatal(false, /não abriu/));
    await assert.rejects(downloadAdImage(IMG, send(jpg, 403)), fatal(false, /não abriu/));
  });
});
