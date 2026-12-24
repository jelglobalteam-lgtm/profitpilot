import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionDayIsClosed } from "../src/lib/session-day-closed.ts";

const now = new Date("2026-12-24T01:00:00Z");

test("hoje, ontem e anteontem voltam a pedir-se à Shopify", () => {
  assert.equal(sessionDayIsClosed("2026-12-24", "Europe/Lisbon", now), false);
  assert.equal(sessionDayIsClosed("2026-12-23", "Europe/Lisbon", now), false);
  assert.equal(sessionDayIsClosed("2026-12-22", "Europe/Lisbon", now), false);
});

test("dias com mais de dois dias ficam fechados", () => {
  assert.equal(sessionDayIsClosed("2026-12-21", "Europe/Lisbon", now), true);
  assert.equal(sessionDayIsClosed("2026-11-30", "Europe/Lisbon", now), true);
});

test("conta os dias no fuso da loja", () => {
  // 01:00 UTC de 24/12 ainda é 23/12 em Nova Iorque: o dia fechado é o 20.
  assert.equal(sessionDayIsClosed("2026-12-21", "America/New_York", now), false);
  assert.equal(sessionDayIsClosed("2026-12-20", "America/New_York", now), true);
});
