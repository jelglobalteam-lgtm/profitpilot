import assert from "node:assert/strict";
import { it } from "node:test";
import { miaUninterpreted } from "../src/lib/mia-coverage.ts";

const t = (h: number) => `2026-12-22T${String(h).padStart(2, "0")}:00:00.000Z`;

it("o aviso «a rotina ainda não leu» só conta mensagens da Mia, nunca as nossas", () => {
  // A última mensagem do grupo (nossa) é posterior ao que a rotina leu, mas a da Mia já está lida.
  assert.equal(miaUninterpreted({ miaUntil: t(12), interpretedUntil: t(17) }), false);
  assert.equal(miaUninterpreted({ miaUntil: t(12), interpretedUntil: t(12) }), false);
  assert.equal(miaUninterpreted({ miaUntil: t(18), interpretedUntil: t(17) }), true);
  assert.equal(miaUninterpreted({ miaUntil: t(12), interpretedUntil: null }), true);
  assert.equal(miaUninterpreted({ miaUntil: null, interpretedUntil: null }), false);
});
