import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionDaysToAsk } from "@/lib/session-days-to-ask";
import { sessionRowsToWrite } from "@/lib/session-rows-to-write";

const day = (sessions: number) => ({ sessions, cart: 0, checkout: 0, completed: 0 });
const keys = ["2026-12-19", "2026-12-20", "2026-12-23"];
const isClosed = (k: string) => k <= "2026-12-20";

test("um dia fechado com o valor da madrugada volta a pedir-se e corrige-se", () => {
  const stored = new Map([["2026-12-19", day(7)], ["2026-12-20", day(5)], ["2026-12-23", day(900)]]);
  assert.deepEqual(sessionDaysToAsk(keys, stored, { askAll: false, hadError: false, isClosed }), ["2026-12-23"]);
  const ask = sessionDaysToAsk(keys, stored, { askAll: true, hadError: false, isClosed });
  assert.deepEqual(ask, keys);
  const rows = keys.map((dateKey) => ({ dateKey, ...day(1000) }));
  assert.deepEqual(sessionRowsToWrite(ask, rows, new Set(keys)).map((r) => r.sessions), [1000, 1000, 1000]);
});

test("sem pedido completo, só se pedem os dias em falta, os abertos e os zeros depois de um erro", () => {
  const stored = new Map([["2026-12-19", day(0)], ["2026-12-23", day(900)]]);
  assert.deepEqual(sessionDaysToAsk(keys, stored, { askAll: false, hadError: false, isClosed }), ["2026-12-20", "2026-12-23"]);
  assert.deepEqual(sessionDaysToAsk(keys, stored, { askAll: false, hadError: true, isClosed }), keys);
});
