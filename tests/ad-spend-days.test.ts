import assert from "node:assert/strict";
import { test } from "node:test";
import { spendBetween } from "@/lib/ad-spend-days";

const rows = [
  { account: "a", day: "2026-12-01", spend: 10.111 },
  { account: "a", day: "2026-12-02", spend: 5 },
  { account: "b", day: "2026-12-02", spend: 7 },
  { account: "b", day: "2026-12-05", spend: 0 },
];

test("soma os dias do período, incluindo o primeiro e o último", () => {
  assert.equal(spendBetween(rows, "2026-12-01", "2026-12-02"), 22.11);
  assert.equal(spendBetween(rows, "2026-12-02", "2026-12-02"), 12);
});

test("só as contas pedidas", () => {
  assert.equal(spendBetween(rows, "2026-12-01", "2026-12-31", ["b"]), 7);
});

test("sem registos é null; registo com zero é zero", () => {
  assert.equal(spendBetween(rows, "2026-11-01", "2026-11-30"), null);
  assert.equal(spendBetween(rows, "2026-12-01", "2026-12-31", ["c"]), null);
  assert.equal(spendBetween(rows, "2026-12-05", "2026-12-05"), 0);
});
