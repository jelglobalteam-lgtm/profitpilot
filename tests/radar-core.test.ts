import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adMetrics, countryCode, estimatedSpend, groupAds, isIgnored, linkKind, pageIdFrom, pieceKey, planTargets, selectAds, tokenWarning, type RadarAd } from "@/lib/radar/core";

const today = "2026-06-30";
const settings = { cpmEur: 10, minSpendEur: 1000, minDays: 7, ignored: ["amazon", "grande.test"] };
let n = 0;
const ad = (o: Partial<RadarAd> = {}): RadarAd => ({
  id: String(++n), pageId: "10", pageName: "Loja Exemplo", country: "DE", start: "2026-06-01", stop: null,
  reach: 200_000, title: `Casaco ${n}`, body: `Texto ${n}`, domain: "loja.test", ...o,
});
const pick = (ads: RadarAd[], o: { seenAds?: string[]; seenPieces?: string[]; limit?: number } = {}) =>
  selectAds({ ads, today, settings, seenAds: new Set(o.seenAds), seenPieces: new Set(o.seenPieces), limit: o.limit ?? 10 });

describe("radar: gasto estimado", () => {
  it("100 mil de alcance a 10 € por mil são 1000 €", () => assert.equal(estimatedSpend(100_000, 10), 1000));
  it("sem alcance não há estimativa", () => assert.equal(estimatedSpend(null, 10), null));
  it("conta o primeiro dia e divide o alcance por dia", () => {
    const m = adMetrics(ad({ start: "2026-06-21", reach: 100_000 }), today, 10);
    assert.equal(m.days, 10);
    assert.equal(m.perDay, 10_000);
  });
  it("um anúncio acabado conta só até acabar", () => assert.equal(adMetrics(ad({ start: "2026-06-01", stop: "2026-06-05" }), today, 10).days, 5));
});

describe("radar: filtro", () => {
  it("passa exatamente nos 1000 € e não passa abaixo", () => {
    assert.equal(pick([ad({ reach: 100_000 })]).length, 1);
    assert.equal(pick([ad({ reach: 99_999 })]).length, 0);
  });
  it("sem alcance não passa", () => assert.equal(pick([ad({ reach: null })]).length, 0));
  it("precisa de 7 dias", () => {
    assert.equal(pick([ad({ start: "2026-06-25" })]).length, 0);
    assert.equal(pick([ad({ start: "2026-06-24" })]).length, 1);
  });
  it("data estragada não passa", () => assert.equal(pick([ad({ start: "" })]).length, 0));
  it("ignora por nome da página e por domínio, com subdomínios", () => {
    assert.equal(isIgnored(ad({ pageName: "Amazon.de" }), settings.ignored), true);
    assert.equal(isIgnored(ad({ domain: "www.grande.test" }), settings.ignored), true);
    assert.equal(isIgnored(ad({ domain: "de.grande.test" }), settings.ignored), true);
    assert.equal(isIgnored(ad({ domain: "naogrande.test" }), settings.ignored), false);
  });
  it("até ao limite, do mais forte para o mais fraco", () => {
    const r = pick([ad({ reach: 150_000 }), ad({ reach: 900_000 }), ad({ reach: 300_000 })], { limit: 2 });
    assert.deepEqual(r.map((x) => x.reach), [900_000, 300_000]);
  });
});

describe("radar: repetidos", () => {
  it("o mesmo anúncio em duas pesquisas conta uma vez", () => {
    const a = ad();
    const r = pick([a, { ...a, country: "AT" }]);
    assert.equal(r.length, 1);
    assert.equal(r[0].versions, 1);
  });
  it("versões da mesma peça juntam-se e fica a mais forte", () => {
    const [g] = groupAds([ad({ title: "Casaco Azul", reach: 5 }), ad({ title: " casaco azul ", reach: 9 })]);
    assert.equal(g.versions, 2);
    assert.equal(g.reach, 9);
  });
  it("sem título distingue pelo texto", () => assert.equal(groupAds([ad({ title: "", body: "um" }), ad({ title: "", body: "dois" })]).length, 2));
  it("título do catálogo não junta peças diferentes", () => assert.equal(groupAds([ad({ title: "{{product.name}}", body: "um" }), ad({ title: "{{product.name}}", body: "dois" })]).length, 2));
  it("uma peça já vista não volta com outro número de anúncio", () => {
    const a = ad({ title: "Casaco Verde" });
    assert.equal(pick([ad({ title: "Casaco Verde" })], { seenPieces: [pieceKey(a)] }).length, 0);
    assert.equal(pick([a], { seenAds: [a.id] }).length, 0);
  });
});

describe("radar: ligações", () => {
  it("coleção, produto e página", () => {
    assert.equal(linkKind("https://x.test/collections/malhas"), "collection");
    assert.equal(linkKind("https://x.test/de/collections/malhas/products/azul?a=1"), "product");
    assert.equal(linkKind("https://x.test/pages/oferta"), "page");
    assert.equal(linkKind("https://x.test/"), null);
    assert.equal(linkKind("javascript:alert(1)"), null);
  });
  it("número da página de Facebook, solto ou numa ligação", () => {
    assert.equal(pageIdFrom("250814371457285"), "250814371457285");
    assert.equal(pageIdFrom("https://www.facebook.com/ads/library/?view_all_page_id=250814371457285"), "250814371457285");
    assert.equal(pageIdFrom("https://www.facebook.com/umaloja"), null);
  });
});

describe("radar: o que procurar", () => {
  const kw = (id: string, o = {}) => ({ id, text: `palavra ${id}`, country: "", searchedAt: null, ...o });
  const cp = (id: string, o = {}) => ({ id, name: `Loja ${id}`, pageId: "12345", country: "", searchedAt: null, ...o });
  const plan = (scope: Parameters<typeof planTargets>[0]["scope"], o: { keywords?: ReturnType<typeof kw>[]; competitors?: ReturnType<typeof cp>[] } = {}) =>
    planTargets({ scope, countries: ["DE", "AT"], keywords: o.keywords ?? [kw("k")], competitors: o.competitors ?? [cp("c")] });

  it("concorrentes primeiro, em cada país das definições", () =>
    assert.deepEqual(plan({ kind: "tudo", value: "" }).map((t) => `${t.kind}-${t.country}`), ["concorrente-DE", "concorrente-AT", "palavra-DE", "palavra-AT"]));
  it("concorrente sem página de Facebook fica de fora", () => assert.equal(plan({ kind: "concorrente", value: "c" }, { competitors: [cp("c", { pageId: "" })] }).length, 0));
  it("só uma palavra, só um concorrente, só um país", () => {
    assert.deepEqual(plan({ kind: "palavra", value: "b" }, { keywords: [kw("a"), kw("b")] }).map((t) => t.id), ["b", "b"]);
    assert.ok(plan({ kind: "concorrente", value: "c" }).every((t) => t.kind === "concorrente"));
    assert.ok(plan({ kind: "pais", value: "FR" }).every((t) => t.country === "FR"));
    assert.equal(plan({ kind: "pais", value: "US" }).length, 0);
  });
  it("o país escrito na palavra manda", () => assert.deepEqual(plan({ kind: "tudo", value: "" }, { competitors: [], keywords: [kw("k", { country: "Alemanha / FR" })] }).map((t) => t.country), ["DE", "FR"]));
  it("começa pelo que não se vê há mais tempo", () => {
    const keywords = [kw("a", { searchedAt: new Date(200), country: "DE" }), kw("b", { searchedAt: new Date(100), country: "DE" }), kw("c", { country: "DE" })];
    assert.deepEqual(plan({ kind: "tudo", value: "" }, { competitors: [], keywords }).map((t) => t.id), ["c", "b", "a"]);
  });
  it("países em português, inglês e código", () => {
    for (const v of ["de", "Alemanha", "GERMANY"]) assert.equal(countryCode(v), "DE");
    assert.equal(countryCode("Marte"), null);
  });
  it("aviso da chave aos 7 dias e depois de expirar", () => {
    const now = new Date("2026-06-30T12:00:00Z");
    const inDays = (d: number) => new Date(now.getTime() + d * 86_400_000);
    assert.equal(tokenWarning(null, now), null);
    assert.equal(tokenWarning(inDays(8), now), null);
    assert.match(tokenWarning(inDays(7), now)!, /7 dias/);
    assert.match(tokenWarning(inDays(-1), now)!, /expirou/);
  });
});
