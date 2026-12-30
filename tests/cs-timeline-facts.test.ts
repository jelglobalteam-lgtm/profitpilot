import assert from "node:assert/strict";
import { test } from "node:test";
import { timelineFacts, timelineFactsStages } from "@/lib/cs-timeline-facts";

const at = (d: number, h = 10) => new Date(Date.UTC(2026, 11, d, h)).toISOString();

test("factos da cronologia: último envio, último email do cliente, aviso de morada e email sem resposta", () => {
  const f = timelineFacts([
    { at: at(1), summary: "Email de morada com erro enviado" },
    { at: at(2), summary: "Email de morada com erro enviado (2.º aviso)" },
    { at: at(3), summary: "Cliente (2/12 21:12 UTC) pede o rastreio", role: "" },
    { at: at(4), summary: "Resposta enviada", role: "nos" },
    { at: at(5), summary: "Resposta NÃO enviada", role: "nos" },
    { at: at(6), summary: "Mia: resposta enviada" },
    { at: at(7), summary: "Agradece, só cortesia (R6)", role: "cliente" },
    { at: null, summary: "Resposta enviada" },
  ]);
  assert.deepEqual(
    [f.count, f.sentAt, f.customerAt, f.lastInAt, f.noReplyAt, f.noticeAt].map((v) => (v instanceof Date ? v.toISOString() : v)),
    [8, at(4), at(7), at(7), at(7), at(1)],
  );
  // A hora citada no texto vale mais do que a hora a que a rotina a registou.
  assert.equal(timelineFacts([{ at: at(3), summary: "Cliente (2/12 21:12 UTC)" }]).customerAt?.toISOString(), "2026-12-02T21:12:00.000Z");
  assert.deepEqual(timelineFacts([]), { count: 0, sentAt: null, customerAt: null, lastInAt: null, noReplyAt: null, noticeAt: null });
});

test("a conta na base de dados usa expressões que ela entende como o JavaScript", () => {
  const text = JSON.stringify(timelineFactsStages);
  // Um \s por trocar não apanharia o espaço que não quebra; lookbehind e classes Unicode leem-se de outra forma.
  assert.doesNotMatch(text.replaceAll("[\\\\s\\\\x{a0}", ""), /\\\\s|\(\?<|\\\\p\{/);
});
