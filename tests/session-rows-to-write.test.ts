import { test } from "node:test";
import assert from "node:assert/strict";
import { sessionRowsToWrite } from "@/lib/session-rows-to-write";

const row = (dateKey: string, sessions: number) => ({ dateKey, sessions, cart: 1, checkout: 1, completed: 1 });

test("grava o que a Shopify devolve, mesmo por cima de um valor guardado", () => {
  const out = sessionRowsToWrite(["2026-12-22"], [row("2026-12-22", 40)], new Set(["2026-12-22"]));
  assert.deepEqual(out, [row("2026-12-22", 40)]);
});

test("dia sem linha e sem valor guardado fica a 0", () => {
  const out = sessionRowsToWrite(["2026-12-23"], [], new Set());
  assert.deepEqual(out, [{ dateKey: "2026-12-23", sessions: 0, cart: 0, checkout: 0, completed: 0 }]);
});

test("dia sem linha que já tinha valor não se apaga com 0", () => {
  const out = sessionRowsToWrite(["2026-12-22", "2026-12-23"], [row("2026-12-23", 5)], new Set(["2026-12-22"]));
  assert.deepEqual(out, [row("2026-12-23", 5)]);
});

test("linha toda a zero não apaga um dia que já tinha valor", () => {
  const zero = { dateKey: "2026-12-22", sessions: 0, cart: 0, checkout: 0, completed: 0 };
  assert.deepEqual(sessionRowsToWrite(["2026-12-22"], [zero], new Set(["2026-12-22"])), []);
  assert.deepEqual(sessionRowsToWrite(["2026-12-22"], [zero], new Set()), [zero]);
});
