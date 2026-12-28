import assert from "node:assert/strict";
import { test } from "node:test";
import { SAVE_FAILED, saveOrError, shownAsPaid, type PaidMark } from "@/lib/invoice-paid-mark";

const mark = (m: Partial<PaidMark>): PaidMark => ({ target: true, status: "saving", from: "lista", unproven: true, ...m });

test("sem toque, vale o que está gravado", () => {
  assert.equal(shownAsPaid(undefined, true), true);
  assert.equal(shownAsPaid(undefined, false), false);
});

test("só aparece como paga depois de gravar", () => {
  assert.equal(shownAsPaid(mark({}), false), false);
  assert.equal(shownAsPaid(mark({ status: "error" }), false), false);
  assert.equal(shownAsPaid(mark({ status: "done" }), false), true);
});

test("anular: continua paga enquanto grava ou se falhar", () => {
  assert.equal(shownAsPaid(mark({ target: false }), true), true);
  assert.equal(shownAsPaid(mark({ target: false, status: "error" }), true), true);
  assert.equal(shownAsPaid(mark({ target: false, status: "done" }), true), false);
});

test("uma gravação falhada dá sempre um texto", async () => {
  assert.deepEqual(await saveOrError(async () => ({ error: "Sem permissão." })), { error: "Sem permissão." });
  assert.deepEqual(await saveOrError(async () => { throw new Error("rede"); }), { error: SAVE_FAILED });
  assert.deepEqual(await saveOrError(async () => ({ ok: true })), { result: { ok: true } });
});
