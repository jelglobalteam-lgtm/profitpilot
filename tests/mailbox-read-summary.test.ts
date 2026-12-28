import { test } from "node:test";
import assert from "node:assert/strict";
import { agoLabel, lastReadSummary } from "@/lib/mailbox-read-summary";

test("lastReadSummary dá a leitura mais recente e põe a caixa mais atrasada primeiro", () => {
  const s = lastReadSummary([
    { address: "a@x.test", storeName: "A", readAt: "2026-01-01T10:00:00.000Z" },
    { address: "b@x.test", storeName: "B", readAt: "2026-01-01T08:00:00.000Z" },
  ], "b@x.test", (last) => last.toISOString() === "2026-01-01T08:00:00.000Z");
  assert.equal(s.late, true);
  assert.equal(s.latest, "2026-01-01T10:00:00.000Z");
  assert.equal(s.boxes[0].address, "b@x.test");
});

test("lastReadSummary sem registos devolve latest null", () => {
  const s = lastReadSummary([], "b@x.test", () => true);
  assert.equal(s.latest, null);
  assert.equal(s.late, false);
});

test("agoLabel em minutos, horas e dias", () => {
  const now = Date.parse("2026-01-02T12:00:00.000Z");
  assert.equal(agoLabel("2026-01-02T11:59:50.000Z", now), "agora mesmo");
  assert.equal(agoLabel("2026-01-02T11:48:00.000Z", now), "há 12 min");
  assert.equal(agoLabel("2026-01-02T09:00:00.000Z", now), "há 3 h");
  assert.equal(agoLabel("2026-01-01T12:00:00.000Z", now), "há 1 dia");
});
