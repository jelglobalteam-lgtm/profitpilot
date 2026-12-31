import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { searchAds, tokenExpiry } from "@/lib/radar/meta";

const TOKEN = "chave-inventada-para-teste";
const q = { country: "DE", terms: "casaco", startedUntil: "2026-06-23", pages: 3 };
const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const wait = async () => {};
/** Cada chamada recebe a resposta seguinte. */
const fake = (...replies: Array<() => Response>) => {
  const urls: string[] = [];
  const f = (async (u: string | URL | Request, o?: RequestInit) => {
    urls.push(String(u));
    assert.equal(new Headers(o?.headers).get("authorization"), `Bearer ${TOKEN}`);
    return replies[Math.min(urls.length, replies.length) - 1]();
  }) as typeof fetch;
  return { urls, deps: { fetch: f, wait } };
};
const row = (id: string, extra = {}) => ({ id, page_id: "1", page_name: "Loja", ad_delivery_start_time: "2026-06-01", eu_total_reach: 5, ad_creative_link_captions: ["WWW.Loja.test/x"], ...extra });

describe("Biblioteca de Anúncios", () => {
  it("segue as páginas pelo cursor e nunca põe a chave no endereço", async () => {
    const f = fake(() => reply({ data: [row("1")], paging: { next: `https://x.test/?access_token=${TOKEN}`, cursors: { after: "abc" } } }), () => reply({ data: [row("2")], paging: { cursors: { after: "fim" } } }));
    const ads = await searchAds(q, TOKEN, f.deps);
    assert.deepEqual(ads.map((a) => a.id), ["1", "2"]);
    assert.equal(ads[0].domain, "www.loja.test");
    assert.equal(f.urls.length, 2);
    assert.match(f.urls[1], /after=abc/);
    for (const u of f.urls) assert.ok(!u.includes(TOKEN));
  });
  it("a parte de um link procura-se como frase exata; as palavras não", async () => {
    const f = fake(() => reply({ data: [] }));
    await searchAds({ ...q, terms: ".it/collections", exact: true }, TOKEN, f.deps);
    await searchAds(q, TOKEN, f.deps);
    assert.equal(new URL(f.urls[0]).searchParams.get("search_type"), "KEYWORD_EXACT_PHRASE");
    assert.equal(new URL(f.urls[0]).searchParams.get("search_terms"), ".it/collections");
    assert.equal(new URL(f.urls[1]).searchParams.get("search_type"), null);
  });
  it("pára no número de páginas pedido", async () => {
    const f = fake(() => reply({ data: [row("1")], paging: { next: "x", cursors: { after: "a" } } }));
    await searchAds({ ...q, pages: 2 }, TOKEN, f.deps);
    assert.equal(f.urls.length, 2);
  });
  it("sem alcance fica null, não zero", async () => {
    const f = fake(() => reply({ data: [row("1", { eu_total_reach: undefined })] }));
    assert.equal((await searchAds(q, TOKEN, f.deps))[0].reach, null);
  });
  it("chave expirada: não repete, é fatal e não mostra a chave", async () => {
    const f = fake(() => reply({ error: { code: 190, message: `token ${TOKEN}` } }, 400));
    await assert.rejects(searchAds(q, TOKEN, f.deps), (e: Error & { fatal: boolean }) => e.fatal && !e.message.includes(TOKEN) && /expirou/.test(e.message));
    assert.equal(f.urls.length, 1);
  });
  it("limite de pedidos: tenta 3 vezes", async () => {
    const f = fake(() => reply({ error: { code: 613 } }, 400));
    await assert.rejects(searchAds(q, TOKEN, f.deps), /esperar/);
    assert.equal(f.urls.length, 3);
  });
  it("uma falha de rede não mostra o endereço nem a chave", async () => {
    const deps = { wait, fetch: (async () => { throw new Error(`falhou ${TOKEN}`); }) as typeof fetch };
    await assert.rejects(searchAds(q, TOKEN, deps), (e: Error) => !e.message.includes(TOKEN));
  });
  it("validade: a data mais próxima, ou null", async () => {
    assert.equal((await tokenExpiry(TOKEN, { wait, fetch: (async () => reply({ data: { expires_at: 200, data_access_expires_at: 100 } })) as typeof fetch }))?.getTime(), 100_000);
    assert.equal(await tokenExpiry(TOKEN, { wait, fetch: (async () => reply({ data: { expires_at: 0 } })) as typeof fetch }), null);
  });
});
