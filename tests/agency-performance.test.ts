import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { adTotals, campaignLines, change, dailySeries, gaugePosition, type AdRow } from "@/lib/agency/performance-core";

const row = (o: Partial<AdRow>): AdRow => ({ campaignId: "1", campaignName: "Vestidos", status: "ENABLED", dateKey: "2026-06-01", spend: 10, impressions: 1000, clicks: 20, conversions: 1, value: 30, ...o });

describe("totais e comparação", () => {
  it("rácios a partir das somas, e não médias de médias", () => {
    const t = adTotals([row({}), row({ spend: 30, clicks: 20, value: 30, conversions: 0 })]);
    assert.equal(t.roas, 1.5);
    assert.equal(t.cpc, 1);
    assert.equal(t.ctr, 2);
    assert.equal(t.cpa, 40);
  });
  it("sem gasto nem cliques não inventa zeros", () => {
    const t = adTotals([]);
    assert.deepEqual([t.roas, t.cpc, t.ctr, t.cpa, t.convRate], [null, null, null, null, null]);
  });
  it("variação só quando há com que comparar", () => {
    assert.equal(change(15, 10), 50);
    assert.equal(change(15, 0), null);
    assert.equal(change(null, 10), null);
  });
});

describe("série e campanhas", () => {
  it("dias sem linhas aparecem a zero", () => {
    const s = dailySeries(["2026-06-01", "2026-06-02"], [row({})], new Map([["2026-06-01", 25]]));
    assert.deepEqual(s.map((p) => [p.dateKey, p.revenue, p.spend, p.storeRoas, p.ctr]), [["2026-06-01", 25, 10, 2.5, 2], ["2026-06-02", 0, 0, null, null]]);
  });
  it("junta por campanha, com a quota do gasto e o último nome bom", () => {
    const l = campaignLines([row({}), row({ dateKey: "2026-06-02", campaignName: "Campanha 123", spend: 20 }), row({ campaignId: "2", campaignName: "Saias", spend: 10 })]);
    assert.deepEqual(l.map((c) => [c.name, c.spend, c.share]), [["Vestidos", 30, 75], ["Saias", 10, 25]]);
  });
  it("uma campanha parada que a sincronização repôs como ligada não aparece ativa nem sem movimento", () => {
    const zero = { spend: 0, impressions: 0, clicks: 0, conversions: 0, value: 0 };
    assert.equal(campaignLines([row({ status: "PAUSED" }), row({ ...zero, dateKey: "2026-06-02", status: "ENABLED" })])[0].active, false);
    assert.equal(campaignLines([row(zero)]).length, 0);
  });
  it("ponteiro: o mínimo fica ao meio", () => {
    assert.equal(gaugePosition(2, 2), 50);
    assert.equal(gaugePosition(9, 2), 100);
    assert.equal(gaugePosition(null, 2), null);
    assert.equal(gaugePosition(2, null), null);
  });
});
