import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { conversionRefreshRange, planConversionUpdates } from "@/lib/ad-conversion-refresh-core";
import { fetchGoogleCampaignConversions } from "@/lib/google-ads";

const row = (campaignId: string, dateKey: string, conversions: number, conversionValue: number) => ({ campaignId, dateKey, conversions, conversionValue });

describe("reler as vendas por campanha", () => {
  it("abrange os últimos 30 dias terminados, sem o de hoje, também na mudança da hora e do ano", () => {
    assert.deepEqual(conversionRefreshRange("2026-01-31"), { from: "2026-01-01", to: "2026-01-30" });
    assert.deepEqual(conversionRefreshRange("2026-04-10"), { from: "2026-03-11", to: "2026-04-09" });
    assert.deepEqual(conversionRefreshRange("2026-01-05"), { from: "2025-12-06", to: "2026-01-04" });
    assert.equal(conversionRefreshRange("x"), null);
  });

  it("corrige para o número atual, sem somar ao que estava", () => {
    const saved = [row("a", "2026-01-01", 1, 10), row("b", "2026-01-01", 2, 20)];
    const google = [row("a", "2026-01-01", 3, 30), row("b", "2026-01-01", 2, 20)];
    const { updates } = planConversionUpdates(saved, google, 100);
    assert.deepEqual(updates, [{ row: saved[0], conversions: 3, conversionValue: 30 }]);
    // Depois de gravado, uma segunda leitura igual não muda nada.
    assert.equal(planConversionUpdates(google, google, 100).updates.length, 0);
  });

  it("não troca dias nem campanhas entre si", () => {
    const saved = [row("a", "2026-01-01", 0, 0), row("a", "2026-01-02", 0, 0), row("b", "2026-01-01", 0, 0)];
    const { updates } = planConversionUpdates(saved, [row("a", "2026-01-02", 1, 10)], 100);
    assert.deepEqual(updates.map((u) => u.row), [saved[1]]);
  });

  it("aplica a parte da conta que cabe à loja", () => {
    const { updates } = planConversionUpdates([row("a", "2026-01-01", 0, 0)], [row("a", "2026-01-01", 4, 100)], 50);
    assert.equal(updates[0].conversions, 2);
    assert.equal(updates[0].conversionValue, 50);
  });

  it("uma venda anulada pelo Google passa a 0, mas uma resposta toda vazia não apaga nada", () => {
    const saved = [row("a", "2026-01-01", 1, 10), row("b", "2026-01-01", 1, 10)];
    const { updates } = planConversionUpdates(saved, [row("b", "2026-01-01", 1, 10)], 100);
    assert.deepEqual(updates, [{ row: saved[0], conversions: 0, conversionValue: 0 }]);
    assert.throws(() => planConversionUpdates(saved, [], 100), /sem vendas nenhumas/);
    assert.equal(planConversionUpdates([row("a", "2026-01-01", 0, 0)], [], 100).updates.length, 0);
  });

  it("conta as vendas sem linha gravada, sem as criar", () => {
    const plan = planConversionUpdates([], [row("a", "2026-01-01", 1, 10), row("b", "2026-01-01", 0, 0)], 100);
    assert.deepEqual(plan, { updates: [], withoutRow: 1 });
  });

  it("pede o intervalo num só pedido, segue as páginas e dá erro se a resposta não se ler", async (t) => {
    const env = { ...process.env };
    Object.assign(process.env, { GOOGLE_ADS_CLIENT_ID: "teste", GOOGLE_ADS_CLIENT_SECRET: "teste" });
    t.after(() => { process.env = env; });
    const result = (date: string) => ({ campaign: { id: "7" }, segments: { date }, metrics: { conversions: 1.5, conversionsValue: 20 } });
    let pages: string[] = [];
    const asked: string[] = [];
    t.mock.method(globalThis, "fetch", async (url: string | URL | Request, init?: RequestInit) => {
      if (String(url).includes("oauth2")) return Response.json({ access_token: "teste", expires_in: 3600 });
      asked.push(JSON.parse(String(init?.body)).query);
      return new Response(pages.shift() ?? "");
    });
    const read = () => fetchGoogleCampaignConversions("autorizacao-de-teste", "1111111111", "2026-01-01", "2026-01-30");
    pages = [JSON.stringify({ results: [result("2026-01-01")], nextPageToken: "2" }), JSON.stringify({ results: [result("2026-01-02")] })];
    assert.deepEqual(await read(), [row("7", "2026-01-01", 1.5, 20), row("7", "2026-01-02", 1.5, 20)]);
    assert.match(asked[0], /BETWEEN '2026-01-01' AND '2026-01-30'/);
    assert.doesNotMatch(asked[0], /cost_micros/);
    pages = ["<html>"];
    await assert.rejects(read(), /sem dados legíveis/);
    pages = [JSON.stringify({ results: [{ metrics: { conversions: 1 } }] })];
    await assert.rejects(read(), /sem campanha ou sem dia/);
  });
});
