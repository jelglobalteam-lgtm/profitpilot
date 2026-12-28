import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { accountChanges, compareSummary, compareWithAccount, type AccountChange, type ChangeEventRow, type CompareCampaign } from "@/lib/agency/compare-core";
import { shiftDay } from "@/lib/agency/rules-core";

const today = "2026-06-20";
const ago = (n: number) => shiftDay(today, -n);
const rules = { breakeven: 2, startBudget: 20, campaignCap: null, storeCap: null };
/** ROAS por dia, do mais recente para o mais antigo; 20 gastos por dia. */
const camp = (roas: number[], o: Partial<CompareCampaign> = {}): CompareCampaign => ({
  id: "1", name: "Teste", status: "ENABLED", budget: 26, sharedBudget: false, days: roas.map((r, i) => ({ dateKey: ago(i + 1), spend: 20, conversions: r ? 1 : 0, value: 20 * r })), ...o,
});
let n = 0;
const change = (daysAgo: number, before: number | null, after: number | null, o: Partial<AccountChange> = {}): AccountChange => ({
  eventId: String(++n), at: `${ago(daysAgo)} 08:00:00`, dateKey: ago(daysAgo), campaignId: "1", field: "budget", created: false, before, after, statusBefore: "", statusAfter: "", by: "a@exemplo.test", ...o,
});
const run = (c: CompareCampaign, changes: AccountChange[], days = 10) => compareWithAccount({ campaigns: [c], changes, rules, from: ago(days), today });
const flat = (n: number, r: number) => Array.from({ length: n }, () => r);

describe("comparar com a conta", () => {
  it("a mesma subida no mesmo dia é igual, com os orçamentos desse dia", () => {
    const [r] = run(camp(flat(12, 4)), [change(5, 20, 26)], 5).filter((x) => x.agency);
    assert.equal(r.kind, "same");
    assert.deepEqual(r.agency, { action: "raise", before: 20, after: 26 });
    assert.deepEqual(r.app, { action: "raise", before: 20, after: 26 });
    assert.equal(r.better, null);
  });
  it("cortar e pausar contam como a mesma direção", () => {
    const [r] = run(camp(flat(12, 1.5), { status: "PAUSED" }), [change(5, null, null, { field: "status", statusBefore: "ENABLED", statusAfter: "PAUSED" })], 5);
    assert.equal(r.kind, "same");
    assert.equal(r.agency?.action, "pause");
    assert.equal(r.app?.action, "cut");
  });
  it("subida na conta quando a app cortava: ao contrário, e o resultado seguinte diz quem acertou", () => {
    const [r] = run(camp(flat(12, 1)), [change(5, 20, 26)], 5).filter((x) => x.agency);
    assert.equal(r.kind, "opposite");
    assert.equal(r.better, "app");
  });
  it("subida na conta com a app à espera: só na conta, com o motivo da app", () => {
    // Perto do mínimo antes; bom depois.
    const [r] = run(camp([4, 4, 4, 4, 4, ...flat(7, 2.1)]), [change(5, 20, 26)], 5).filter((x) => x.agency);
    assert.equal(r.kind, "agencyOnly");
    assert.equal(r.app, null);
    assert.match(r.appReason, /perto do mínimo/);
    assert.equal(r.better, "agency");
  });
  it("se a app já tinha mudado de ideias, não é ao contrário: são duas decisões", () => {
    // Até há 6 dias cortava; há 5 dias a média já estava perto do mínimo.
    const rows = run(camp([2, 2, 2, 2, 2, 3.4, 1.4, 1.4, 1.4, 1.4, 1.4, 1.4], { budget: 26 }), [change(5, 20, 26)], 6);
    assert.deepEqual(rows.filter((r) => r.dateKey <= ago(5)).map((r) => r.kind).sort(), ["agencyOnly", "appOnly"]);
  });
  it("dias seguidos com a mesma opinião sem ninguém mexer contam uma vez", () => {
    const rows = run(camp(flat(14, 1.5), { budget: 20 }), []);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].kind, "appOnly");
    assert.equal(rows[0].dateKey, ago(10));
    assert.equal(rows[0].better, "app");
  });
  it("diz desde quando a app já o dizia", () => {
    const [r] = run(camp(flat(14, 1.5)), [change(4, 20, 16)], 8).filter((x) => x.agency);
    assert.equal(r.kind, "same");
    assert.equal(r.appSince, ago(8));
  });
  it("uma opinião de hoje ainda não conta contra ninguém", () => {
    const rows = run(camp(flat(12, 1.5), { budget: 20 }), [], 0);
    assert.deepEqual(rows.map((r) => r.kind), ["open"]);
    assert.equal(compareSummary(rows).total, 0);
  });
  it("criar, voltar a ligar e mudanças que se anulam não são decisões", () => {
    const changes = [
      change(9, null, 20, { created: true }), change(9, null, null, { field: "status", created: true, statusAfter: "ENABLED" }), change(9, 20, 30),
      change(5, null, null, { field: "status", statusBefore: "PAUSED", statusAfter: "ENABLED" }),
      change(3, 20, 26), change(3, 26, 20, { at: `${ago(3)} 09:00:00` }),
    ];
    assert.equal(run(camp(flat(9, 2.1)), changes).filter((r) => r.agency).length, 0);
  });
  it("antes de existir ou enquanto esteve parada, a app não diz nada", () => {
    assert.equal(run(camp(flat(12, 4)), [change(0, null, null, { field: "status", created: true, statusAfter: "ENABLED" })]).length, 0);
    const rows = run(camp(flat(14, 1.5), { status: "ENABLED" }), [change(2, null, null, { field: "status", statusBefore: "PAUSED", statusAfter: "ENABLED" })]);
    assert.ok(rows.every((r) => r.dateKey > ago(2)));
  });
  it("o resumo soma tudo e separa o que não se consegue avaliar", () => {
    const rows = [...run(camp(flat(12, 4)), [change(5, 20, 26)], 5), ...run(camp(flat(12, 1)), [change(2, 20, 26)], 2)];
    const s = compareSummary(rows);
    assert.equal(s.total, s.same + s.opposite + s.agencyOnly + s.appOnly);
    assert.equal(s.appBetter + s.agencyBetter + s.unknown, s.total - s.same);
    assert.ok(s.unknown >= 1);
  });
});

describe("histórico do Google", () => {
  const ev = (o: NonNullable<ChangeEventRow["changeEvent"]>): ChangeEventRow => ({ changeEvent: { resourceName: `customers/1/changeEvents/${++n}`, changeDateTime: "2026-06-18 07:30:12.123456", resourceChangeOperation: "UPDATE", userEmail: "a@exemplo.test", ...o } });
  it("liga cada orçamento à campanha, mesmo quando o Google não a diz", () => {
    const [c] = accountChanges([ev({ changeResourceType: "CAMPAIGN_BUDGET", changeResourceName: "customers/1/campaignBudgets/9", oldResource: { campaignBudget: { amountMicros: "20000000" } }, newResource: { campaignBudget: { amountMicros: "26000000" } } })], new Map([["customers/1/campaignBudgets/9", "77"]]));
    assert.deepEqual([c.campaignId, c.before, c.after, c.dateKey, c.at], ["77", 20, 26, "2026-06-18", "2026-06-18 07:30:12"]);
  });
  it("lê pausas e remoções e ignora o que não é orçamento nem estado", () => {
    const rows = [
      ev({ changeResourceType: "CAMPAIGN", campaign: "customers/1/campaigns/5", oldResource: { campaign: { status: "ENABLED" } }, newResource: { campaign: { status: "PAUSED" } } }),
      ev({ changeResourceType: "CAMPAIGN", changeResourceName: "customers/1/campaigns/6", resourceChangeOperation: "REMOVE" }),
      ev({ changeResourceType: "CAMPAIGN", campaign: "customers/1/campaigns/5", newResource: { campaign: {} } }),
      ev({ changeResourceType: "CAMPAIGN_BUDGET", changeResourceName: "customers/1/campaignBudgets/desconhecido", newResource: { campaignBudget: { amountMicros: "1000000" } } }),
    ];
    assert.deepEqual(accountChanges(rows, new Map()).map((c) => [c.campaignId, c.statusAfter]), [["5", "PAUSED"], ["6", "REMOVED"]]);
  });
});
