import { test } from "node:test";
import assert from "node:assert/strict";
import { buildBoard, campaignName, emailWarnings, flowKind, orderMoney, parseCheckouts, parseOrders, parseSends, parseVisits, type EmailSendDay, type EmailVisitDay } from "@/lib/email/flows-core";
import { addDaysToDateKey } from "@/lib/store-timezone";

const TODAY = "2026-05-31";
const back = (n: number) => addDaysToDateKey(TODAY, -n, "UTC");
const visit = (n: number, campaign: string, visits = 1): EmailVisitDay => ({ day: back(n), campaign, visits, checkouts: 0, completed: 0 });
const sent = (n: number, id: string, title: string, sends = 1): EmailSendDay => ({ day: back(n), id, title, sends, clicks: 0, complaints: 0, unsubscribes: 0 });
const daily = (campaign: string, from: number, to: number, visits = 1) => Array.from({ length: from - to + 1 }, (_, i) => visit(from - i, campaign, visits));
const lost = (perDay: number) => Array.from({ length: 30 }, (_, i) => ({ day: back(i), reached: perDay + 1, completed: 1 }));

test("lê as linhas da Shopify e ignora as que não têm dia", () => {
  assert.deepEqual(parseVisits([{ day: "2026-05-30", utm_campaign: "Ola_180400000001", sessions: "3", sessions_that_reached_checkout: 1, sessions_that_completed_checkout: null }, { utm_campaign: "x" }, null]), [
    { day: "2026-05-30", campaign: "Ola_180400000001", visits: 3, checkouts: 1, completed: 0 },
  ]);
  assert.deepEqual(parseVisits(null), []);
  assert.deepEqual(parseCheckouts([{ day: "2026-05-30T00:00:00Z", sessions_that_reached_checkout: "4", sessions_that_completed_checkout: "1" }]), [{ day: "2026-05-30", reached: 4, completed: 1 }]);
});

test("um reembolso noutro dia não conta como outra encomenda", () => {
  const rows = [
    { day: "2026-05-20", order_utm_campaign: "A", order_id: "1001", orders: 0, net_sales: "-20" },
    { day: "2026-05-10", order_utm_campaign: "A", order_id: "gid://shopify/Order/1001", orders: 1, net_sales: "50" },
  ];
  assert.deepEqual(parseOrders(rows), [{ day: "2026-05-10", campaign: "A", orderId: "1001", netSales: 30 }]);
});

test("o reembolso de uma compra antiga não aparece como encomenda", () => {
  assert.deepEqual(parseOrders([{ day: "2026-05-20", order_utm_campaign: "A", order_id: "1001", orders: 0, net_sales: "-20" }]), []);
});

test("a margem segue o modo de custos da loja", () => {
  const o = { netRevenue: 100, cogs: 40, fees: 3, manualCogs: 30, amountsBase: { netRevenue: 90, cogs: 36, fees: 2 } };
  assert.deepEqual(orderMoney(o, "shopify"), { revenue: 90, margin: 52 });
  assert.deepEqual(orderMoney(o, "order"), { revenue: 90, margin: 58 });
  assert.deepEqual(orderMoney(o, "day"), { revenue: 90, margin: null });
  assert.deepEqual(orderMoney({ netRevenue: 100, cogs: 0, fees: 3 }, "shopify"), { revenue: 100, margin: null });
});

test("nome e tipo saem do assunto do email", () => {
  assert.equal(campaignName("Completa il tuo ordine!_180400000001"), "Completa il tuo ordine!");
  assert.equal(campaignName(""), "Email sem nome");
  assert.equal(flowKind("Completa il tuo ordine!_180400000001"), "checkout");
  assert.equal(flowKind("Complete your order_180400000001"), "checkout");
  assert.equal(flowKind("Riprendi da dove avevi lasciato!_180400000001"), "produto");
  assert.equal(flowKind("Ci manchi!_180400000001"), "clientes_antigos");
  assert.equal(flowKind("Sabato speciale_180400000001"), "outro");
});

test("o quadro soma por email e só no período", () => {
  const orders = [
    { day: back(2), campaign: "A", orderId: "1001", netSales: 50 },
    { day: back(3), campaign: "A", orderId: "1002", netSales: 40 },
    { day: back(60), campaign: "A", orderId: "1003", netSales: 90 },
  ];
  const money = new Map([["1001", { revenue: 50, margin: 20 }], ["1002", { revenue: 40, margin: 10 }]]);
  const b = buildBoard([visit(1, "A", 5), visit(4, "B", 2), visit(60, "A", 9)], orders, money, (d) => d >= back(30));
  assert.deepEqual(b.flows.map((f) => [f.name, f.visits, f.orders, f.revenue, f.margin]), [["A", 5, 2, 90, 30], ["B", 2, 0, 0, 0]]);
  assert.deepEqual([b.visits, b.orders, b.revenue, b.margin, b.unknownOrders], [7, 2, 90, 30, 0]);
});

test("sem custo ou sem a encomenda na app, a margem não se inventa", () => {
  const orders = [{ day: back(2), campaign: "A", orderId: "1001", netSales: 50 }, { day: back(2), campaign: "B", orderId: "1002", netSales: 50 }];
  const b = buildBoard([], orders, new Map([["1001", { revenue: 50, margin: null }]]), (d) => d >= back(30));
  assert.deepEqual(b.flows.map((f) => f.revenue), [50, null]);
  assert.deepEqual([b.orders, b.revenue, b.margin, b.unknownOrders], [2, 50, null, 1]);
});

test("avisa quando um fluxo automático deixa de trazer visitas", () => {
  const w = emailWarnings(daily("Fluxo_180400000001", 35, 8), [], TODAY);
  assert.equal(w.length, 1);
  assert.match(w[0].title, /«Fluxo» parou/);
});

test("não avisa se ainda traz visitas, se era campanha única ou se trazia pouca gente", () => {
  assert.deepEqual(emailWarnings(daily("Fluxo", 35, 3), [], TODAY), []);
  assert.deepEqual(emailWarnings(daily("Campanha", 12, 10, 30), [], TODAY), []);
  assert.deepEqual(emailWarnings([12, 15, 18, 21, 24, 27, 30, 33].map((n) => visit(n, "Raro")), [], TODAY), []);
});

test("avisa quando há muitos checkouts a meio e o email não traz ninguém", () => {
  const other = daily("Riprendi da dove avevi lasciato!", 35, 1);
  assert.deepEqual(emailWarnings(other, lost(30), TODAY).map((w) => w.id), ["checkout"]);
  assert.deepEqual(emailWarnings([...other, visit(3, "Completa il tuo ordine!")], lost(30), TODAY), []);
  assert.deepEqual(emailWarnings(other, lost(5), TODAY), []);
});

test("um fluxo de checkout que parou dá um só aviso", () => {
  assert.equal(emailWarnings(daily("Completa il tuo ordine!", 45, 15, 2), lost(30), TODAY).length, 1);
});

test("loja que não usa os emails da Shopify não recebe avisos", () => {
  assert.deepEqual(emailWarnings([], lost(100), TODAY), []);
});

test("lê os envios e ignora linhas sem dia ou sem email", () => {
  const row = { day: "2026-05-30", marketing_activity_id: "gid://shopify/MarketingActivity/180400000001", marketing_activity_title: "Ola", engagements_sends: "12", engagements_unique_clicks: "3", engagements_complaints: 1, engagements_unsubscribes: null };
  assert.deepEqual(parseSends([row, { ...row, day: null }, { ...row, marketing_activity_id: null }]), [
    { day: "2026-05-30", id: "180400000001", title: "Ola", sends: 12, clicks: 3, complaints: 1, unsubscribes: 0 },
  ]);
  assert.deepEqual(parseSends(null), []);
});

test("os envios juntam-se às visitas pelo número do email, mesmo com o assunto mudado", () => {
  const sends = [sent(1, "180400000001", "Assunto novo", 10), sent(5, "180400000001", "Assunto novo", 5), sent(60, "180400000001", "Assunto novo", 99), sent(2, "180400000002", "Sem visitas", 7)];
  const b = buildBoard([visit(1, "Assunto novo_180400000001", 2), visit(3, "Assunto velho_180400000001", 1)], [], new Map(), (d) => d >= back(30), sends);
  assert.deepEqual(b.flows.map((f) => [f.name, f.sent, f.visits, f.lastSent]), [["Assunto novo", 15, 3, back(1)], ["Sem visitas", 7, 0, back(2)]]);
  assert.equal(b.sent, 22);
});

test("sem envios lidos, o número fica por saber e não a zero", () => {
  const b = buildBoard([visit(1, "A_180400000001", 2)], [], new Map(), () => true);
  assert.deepEqual([b.sent, b.flows[0].sent], [null, null]);
});

test("um email que continua a sair não está parado", () => {
  const visits = daily("Fluxo_180400000001", 35, 8);
  assert.deepEqual(emailWarnings(visits, [], TODAY, [sent(2, "180400000001", "Fluxo")]), []);
  assert.equal(emailWarnings(visits, [], TODAY, [sent(9, "180400000001", "Fluxo")]).length, 1);
});

test("com o email de checkout a sair, não se avisa que ele não funciona", () => {
  const other = daily("Riprendi da dove avevi lasciato!", 35, 1);
  assert.deepEqual(emailWarnings(other, lost(30), TODAY, [sent(0, "180400000003", "Completa il tuo ordine!", 3)]), []);
  assert.equal(emailWarnings(other, lost(30), TODAY, [sent(20, "180400000003", "Completa il tuo ordine!", 3)]).length, 1);
});
