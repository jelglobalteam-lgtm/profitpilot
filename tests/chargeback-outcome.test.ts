import { test } from "node:test";
import assert from "node:assert/strict";
import { disputeOutcome, outcomeSentence, outcomeTotals } from "@/lib/chargeback-outcome";

test("disputeOutcome separa ganhas, perdidas e em curso", () => {
  assert.equal(disputeOutcome("won"), "ganha");
  assert.equal(disputeOutcome("WON"), "ganha");
  assert.equal(disputeOutcome("lost"), "perdida");
  assert.equal(disputeOutcome("accepted"), "perdida");
  assert.equal(disputeOutcome("charge-refunded"), "perdida");
  assert.equal(disputeOutcome("needs_response"), "em_curso");
  assert.equal(disputeOutcome("under_review"), "em_curso");
  assert.equal(disputeOutcome(null), "em_curso");
});

test("outcomeTotals soma contagens e valores por resultado", () => {
  const t = outcomeTotals([
    { status: "won", amount: 50 },
    { status: "lost", amount: 20 },
    { status: "needs_response", amount: 10 },
    { status: "won", amount: 5 },
  ]);
  assert.deepEqual(t.ganha, { count: 2, amount: 55 });
  assert.deepEqual(t.perdida, { count: 1, amount: 20 });
  assert.deepEqual(t.em_curso, { count: 1, amount: 10 });
});

test("outcomeSentence diz o resultado em português simples", () => {
  assert.equal(outcomeSentence(outcomeTotals([])), "Nenhuma disputa no período.");
  assert.equal(outcomeSentence(outcomeTotals([{ status: "won", amount: 1 }])), "1 disputa no período: ganha.");
  assert.equal(
    outcomeSentence(
      outcomeTotals([
        { status: "won", amount: 1 },
        { status: "lost", amount: 1 },
        { status: "under_review", amount: 1 },
      ]),
    ),
    "3 disputas no período: 1 ganha, 1 perdida, 1 em curso.",
  );
});
