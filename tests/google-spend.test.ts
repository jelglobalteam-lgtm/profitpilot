import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { cleanError, readSpendToday, type SpendAccount } from "@/lib/google-spend-core";
import { fetchGoogleAdSpendForDay } from "@/lib/google-ads";

const account = (store: string, customerId: string): SpendAccount => ({ store, savedTimezone: "Europe/Rome", customerId, refreshToken: "segredo-de-teste" });
const clock = () => new Date("2026-01-01T23:30:00Z");

describe("gasto de hoje no Google Ads", () => {
  it("pede o dia do fuso da conta, não o da loja", async () => {
    const asked: string[] = [];
    const [r] = await readSpendToday(
      [account("Loja A", "111-111-1111")],
      { timezone: async () => "Europe/Lisbon", spend: async (_a, day) => (asked.push(day), { spend: 12.345678, currency: "USD" }) },
      clock,
    );
    assert.deepEqual(asked, ["2026-01-01"]);
    assert.deepEqual(r, { lojas: ["Loja A"], gasto_hoje: 12.35, moeda: "USD", dia: "2026-01-01", fuso: "Europe/Lisbon", lido_as: "2026-01-01T23:30:00.000Z" });
  });

  it("sem fuso do Google usa o guardado, mesmo que a pergunta falhe", async () => {
    const [r] = await readSpendToday([account("Loja A", "1111111111")], { timezone: async () => Promise.reject(new Error("sem gestor")), spend: async () => ({ spend: 1, currency: "EUR" }) }, clock);
    assert.equal(r.dia, "2026-01-02");
    assert.equal(r.fuso, "Europe/Rome");
  });

  it("a mesma conta em duas lojas conta uma só vez", async () => {
    let calls = 0;
    const out = await readSpendToday(
      [account("Loja A", "111-111-1111"), account("Loja B", "1111111111"), account("Loja C", "2222222222")],
      { timezone: async () => "Europe/Lisbon", spend: async () => (calls++, { spend: 5, currency: "USD" }) },
      clock,
    );
    assert.equal(calls, 2);
    assert.deepEqual(out.map((r) => r.lojas), [["Loja A", "Loja B"], ["Loja C"]]);
  });

  it("uma falha fica vazia, nunca zero, não estraga as outras e não mostra a chave", async () => {
    const out = await readSpendToday(
      [account("Loja A", "1111111111"), account("Loja B", "2222222222")],
      {
        timezone: async () => "Europe/Lisbon",
        spend: async (a) => {
          if (a.store === "Loja A") throw new Error("quota");
          return { spend: 0, currency: "USD" };
        },
      },
      clock,
    );
    assert.equal(out[0].gasto_hoje, null);
    assert.equal(out[0].erro, "quota");
    assert.equal(out[1].gasto_hoje, 0);
    assert.ok(!JSON.stringify(out).includes("segredo-de-teste"));
    assert.ok(!JSON.stringify(out).includes("1111111111"));
  });

  it("um gasto 0 verdadeiro vem como 0, sem adivinhar a moeda", async () => {
    const [r] = await readSpendToday([account("Loja A", "1111111111")], { timezone: async () => null, spend: async () => ({ spend: 0, currency: "USD" }) }, clock);
    assert.equal(r.gasto_hoje, 0);
    assert.equal(r.moeda, null);
  });

  it("uma resposta ilegível do Google dá erro só a quem pede leitura estrita", async (t) => {
    const env = { ...process.env };
    Object.assign(process.env, { GOOGLE_ADS_CLIENT_ID: "teste", GOOGLE_ADS_CLIENT_SECRET: "teste", GOOGLE_ADS_DEVELOPER_TOKEN: "teste" });
    t.after(() => { process.env = env; });
    const pages = ["<html>", JSON.stringify({ results: [{ metrics: { costMicros: "5000000" } }], nextPageToken: "2" }), ""];
    let ads: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request) =>
      String(url).includes("oauth2") ? Response.json({ access_token: "teste", expires_in: 3600 }) : new Response(ads.shift() ?? "", { status: 200 }),
    );
    const read = (strict?: boolean) => fetchGoogleAdSpendForDay("autorizacao-de-teste", "1111111111", "2026-01-01", undefined, strict);
    for (const queue of [[pages[0]], [pages[1], pages[2]]]) {
      ads = [...queue];
      await assert.rejects(read(true), /sem dados legíveis/);
    }
    ads = [pages[0]];
    assert.equal((await read()).spend, 0);
  });

  it("se a autorização de uma loja falhar, tenta a da outra", async () => {
    const [r] = await readSpendToday(
      [account("Loja A", "1111111111"), account("Loja B", "1111111111")],
      {
        timezone: async () => "Europe/Lisbon",
        spend: async (a) => {
          if (a.store === "Loja A") throw new Error("expirou");
          return { spend: 7, currency: "USD" };
        },
      },
      clock,
    );
    assert.equal(r.gasto_hoje, 7);
    assert.equal(r.erro, undefined);
  });

  it("o erro não mostra a conta, emails nem chaves", () => {
    const msg = cleanError(new Error(`Sem permissão na conta (1111111111) ou 111-111-1111, pessoa@exemplo.test, ${"x".repeat(60)}`));
    assert.doesNotMatch(msg, /1111|exemplo|xxxx/);
    assert.match(msg, /^Sem permissão/);
    assert.equal(cleanError(null), "Falha ao ler o Google Ads.");
  });
});
