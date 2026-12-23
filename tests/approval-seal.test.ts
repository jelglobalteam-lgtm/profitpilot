import { test } from "node:test";
import assert from "node:assert/strict";
import { compensationSealOk, messageSealOk, promiseSealOk, sealCompensation, sealMessage, sealPromise } from "@/lib/approval-seal";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const at = new Date("2026-12-23T10:00:00Z");

test("o selo só vale para o texto, o custo e a hora aprovados", () => {
  const m = { id: "1", chatJid: "g", text: "a", textPt: "b", maxEur: 15, approvedAt: at };
  const seal = sealMessage(m);
  assert.ok(messageSealOk(m, seal));
  for (const o of [{ id: "2" }, { text: "x" }, { textPt: "x" }, { maxEur: 16 }, { maxEur: null }, { approvedAt: new Date(0) }]) assert.ok(!messageSealOk({ ...m, ...o }, seal));
  assert.ok(!messageSealOk(m, ""));
  assert.ok(!messageSealOk(m, undefined));
});

test("compensações e promessas: mudar o valor ou o texto quebra o selo", () => {
  const c = { caseId: "1", kind: "credito", percent: 50, amount: 20, baseAmount: null, confirmedAt: at };
  assert.ok(compensationSealOk(c, sealCompensation(c)));
  assert.ok(!compensationSealOk({ ...c, amount: 21 }, sealCompensation(c)));
  const p = { caseId: "1", reply: " texto ", maxEur: 0, at };
  assert.ok(promiseSealOk({ ...p, reply: "texto" }, sealPromise(p)));
  assert.ok(!promiseSealOk({ ...p, reply: "outro" }, sealPromise(p)));
});
