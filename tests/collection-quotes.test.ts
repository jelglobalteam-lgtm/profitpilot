import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  advertisedCollections,
  collectionQuotesReport,
  needsQuote,
  pfIndex,
  pickQuotes,
  previousDay,
  sessionRows,
  todayIn,
  type CollectionPlan,
} from "../src/lib/primeflow/collection-quotes.ts";

const rows = (list: Array<[string, string, number]>) => list.map(([path, day, sessions]) => ({ path, day, sessions }));
const item = (n: number, status = "Not quoted", pf: number | null = 1000 + n) => ({ shopifyId: String(n), title: `P${n}`, pfId: pf, pfStatus: status });

describe("datas", () => {
  it("dia anterior atravessa meses e anos", () => {
    assert.equal(previousDay("2027-01-01"), "2026-12-31");
    assert.equal(previousDay("2026-03-01"), "2026-02-28");
  });
  it("hoje no fuso da loja", () => {
    const at = new Date("2026-12-20T23:30:00Z");
    assert.equal(todayIn("Europe/Rome", at), "2026-12-21");
    assert.equal(todayIn("Europe/London", at), "2026-12-20");
  });
});

describe("advertisedCollections", () => {
  const data = rows([
    ["/collections/giacche", "2026-12-20", 900],
    ["/collections/giacche", "2026-12-19", 800],
    ["/collections/giacche", "2026-12-21", 5000],
    ["/collections/maglioni", "2026-12-20", 60],
    ["/collections/maglioni", "2026-12-19", 50],
    ["/collections/pantaloni", "2026-12-20", 40],
    ["/collections/pantaloni", "2026-12-18", 400],
    ["/collections/all", "2026-12-20", 500],
    ["/products/x", "2026-12-20", 500],
  ]);
  it("soma ontem e anteontem, ignora hoje, dias antigos, /all e produtos", () => {
    assert.deepEqual(advertisedCollections(data, "2026-12-21", 100), [
      { handle: "giacche", sessions: 1700 },
      { handle: "maglioni", sessions: 110 },
    ]);
  });
  it("uma coleção que deixou de ser anunciada sai", () => {
    assert.deepEqual(advertisedCollections(data, "2026-12-21", 200), [{ handle: "giacche", sessions: 1700 }]);
  });
  it("lê as linhas do ShopifyQL", () => {
    assert.deepEqual(sessionRows([{ landing_page_path: "/collections/a", day: "2026-12-20", sessions: "12" }, { day: "x" }]), [
      { path: "/collections/a", day: "2026-12-20", sessions: 12 },
    ]);
  });
});

describe("pfIndex e needsQuote", () => {
  it("só a loja certa, por id do Shopify", () => {
    const idx = pfIndex(
      [
        { product_id: "1", product_shopify_id: "10", store_name: "7ff85d-50", status: "Not quoted" },
        { product_id: "2", product_shopify_id: "10", store_name: "cvdjph-i1", status: "Not quoted" },
        { product_id: "3", product_shopify_id: "11", store_name: "7ff85d-50", status: "Bidding" },
      ],
      "7ff85d-50",
    );
    assert.deepEqual(idx.get("10"), { id: 1, status: "Not quoted" });
    assert.deepEqual(idx.get("11"), { id: 3, status: "Bidding" });
  });
  it("só se pede o que está Not quoted e existe na PrimeFlow", () => {
    assert.equal(needsQuote(item(1)), true);
    assert.equal(needsQuote(item(1, "Bidding")), false);
    assert.equal(needsQuote(item(1, "Quotation accepted - bestseller requote")), false);
    assert.equal(needsQuote(item(1, "Not quoted", null)), false);
  });
});

describe("pickQuotes", () => {
  const plan = (handle: string, sessions: number, items: ReturnType<typeof item>[]): CollectionPlan => ({ store: "s", handle, title: handle, sessions, items });
  it("um de cada coleção e o resto na que tem mais visitas, pela ordem", () => {
    const picks = pickQuotes(
      [plan("b", 500, [item(21), item(22)]), plan("a", 900, [item(1, "Bidding"), item(2), item(3), item(4)]), plan("c", 200, [item(31)])],
      5,
    );
    assert.deepEqual(
      picks.map((p) => `${p.handle}${p.position}`),
      ["a2", "b1", "c1", "a3", "a4"],
    );
  });
  it("se a primeira coleção esgota, passa à seguinte", () => {
    const picks = pickQuotes([plan("a", 900, [item(1)]), plan("b", 500, [item(21), item(22), item(23)])], 4);
    assert.deepEqual(picks.map((p) => p.pfId), [1001, 1021, 1022, 1023]);
  });
  it("mais coleções do que o limite: as com mais visitas primeiro", () => {
    const picks = pickQuotes([plan("a", 1, [item(1)]), plan("b", 3, [item(2)]), plan("c", 2, [item(3)])], 2);
    assert.deepEqual(picks.map((p) => p.handle), ["b", "c"]);
  });
  it("o mesmo produto em duas coleções só se pede uma vez", () => {
    const picks = pickQuotes([plan("a", 9, [item(1), item(2)]), plan("b", 5, [item(1), item(3)])], 5);
    assert.deepEqual(picks.map((p) => p.pfId), [1001, 1003, 1002]);
  });
  it("nada por pedir", () => {
    assert.deepEqual(pickQuotes([plan("a", 9, [item(1, "Bidding")])], 5), []);
  });
});

describe("collectionQuotesReport", () => {
  it("diz o que pedir e o que falta na PrimeFlow", () => {
    const plans: CollectionPlan[] = [{ store: "s", handle: "a", title: "A", sessions: 900, items: [item(1), item(2, "Bidding"), item(3, "", null)] }];
    const text = collectionQuotesReport(plans, pickQuotes(plans, 5), [], { limit: 5, minSessions: 100, first: 24 });
    assert.match(text, /900 visitas; 3 produtos; 1 já com cotação ou pedido; 1 por pedir; 1 sem produto na PrimeFlow \(P3\)/);
    assert.match(text, /product_ids \[1001\] e confirm=true/);
  });
});
