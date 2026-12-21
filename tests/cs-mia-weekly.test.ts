import { test } from "node:test";
import assert from "node:assert/strict";
import { miaWeeklyTimeline } from "../src/lib/cs-mia-weekly.ts";

// Dados inventados.
test("semana a semana: encomendas e imposto por loja, faturas recebidas, recargas e saldo", () => {
  const weeks = miaWeeklyTimeline({
    invoices: [
      { number: "F1-X", issueDate: "2099-01-05T00:00:00Z", storeName: "a", amount: 10, quantity: 2 },
      { number: "F2-X", issueDate: "2099-01-07T00:00:00Z", storeName: "b", amount: 5, quantity: 1 },
      { number: "F3-X", issueDate: "2099-01-08T00:00:00Z", storeName: "z", amount: 3, quantity: 1 },
      { number: "F4-X", issueDate: "2099-01-13T00:00:00Z", storeName: "a", amount: 20, quantity: 4 },
    ],
    announced: [{ number: "F1", at: "2099-01-05T10:00:00Z" }, { number: "F9", at: "2099-01-06T10:00:00Z" }],
    payments: [
      { date: "2099-01-06", usd: 100, credited: { at: "2099-01-07T02:00:00Z", eur: 90 } },
      { date: "2099-01-14", usd: 200, credited: null },
    ],
    ledger: [{ at: "2099-01-06T10:00:00Z", stated: 50 }, { at: "2099-01-11T10:00:00Z", stated: 30 }],
    stores: [{ id: "a", name: "Loja A" }, { id: "b", name: "Loja B" }],
    weeks: 2,
    now: Date.parse("2099-01-15T12:00:00Z"),
  });
  assert.equal(weeks.length, 2);
  const [cur, prev] = weeks;
  assert.equal(prev.start, "2099-01-05");
  assert.deepEqual(prev.stores.map((s) => [s.store, s.orders, s.tax]), [["Loja A", 2, 10], ["Loja B", 1, 5], ["Outras lojas", 1, 3]]);
  assert.equal(prev.tax, 18);
  assert.deepEqual([prev.announced, prev.received], [2, 1]);
  assert.equal(prev.payments[0].status, "creditada");
  assert.equal(prev.balance?.stated, 30);
  assert.equal(cur.payments[0].status, "por_creditar");
  assert.equal(cur.balance?.stated, 30);
  assert.equal(cur.stores.find((s) => s.store === "Loja B")?.orders, 0);
});
