import assert from "node:assert/strict";
import { test } from "node:test";
import { caseTextOf, isLite, textIsCurrent, withText } from "@/lib/cs-case-lite";
import type { CsCaseView } from "@/lib/cs-types";

const entry = (emailPt: string) => ({ n: 1, at: "2026-12-01T10:00:00.000Z", summary: "Email do cliente", role: "cliente" as const, emailOriginal: "", emailPt });
const full = { id: "a", status: "resolvido", orderNumber: "#1001", updatedAt: "2026-12-02T10:00:00.000Z", timeline: [entry("Olá, boa tarde")], timelineCount: 1, proposedReply: "Buongiorno", proposedReplyPt: "Bom dia", lastCustomerEmailPt: "Olá, boa tarde", lastCustomerEmailOriginal: "", lastCustomerEmailNewerSummary: "", lastCustomerEmailAt: null } as unknown as CsCaseView;
const lite = { ...full, lite: true, timeline: [], lastCustomerEmailPt: "", proposedReply: "", proposedReplyPt: "" } as CsCaseView;

test("só vem sem texto o que não espera decisão nem tem uma pergunta", () => {
  for (const status of ["resolvido", "respondido", "a_aguardar_cliente", "a_aguardar_fornecedor"]) assert.equal(isLite({ status, decisionQuestion: "" }), true);
  for (const status of ["para_aprovar", "escalar", "reembolso"]) assert.equal(isLite({ status }), false);
  assert.equal(isLite({ status: "a_aguardar_cliente", decisionQuestion: "Aceita?" }), false);
});

test("o texto lido completa o caso e não mexe no resto", () => {
  const c = withText(lite, caseTextOf(full));
  assert.equal(c.lite, false);
  assert.equal(c.lastCustomerEmailPt, "Olá, boa tarde");
  assert.equal(c.timeline[0].emailPt, "Olá, boa tarde");
  assert.equal(c.proposedReply, "Buongiorno");
  assert.equal(c.proposedReplyPt, "Bom dia");
  assert.equal(c.timelineCount, 1);
  assert.equal(c.orderNumber, "#1001");
});

test("um texto mais antigo do que o caso não se usa", () => {
  const changed = { ...lite, updatedAt: "2026-12-03T10:00:00.000Z" } as CsCaseView;
  assert.equal(textIsCurrent(changed, caseTextOf(full)), false);
  assert.equal(withText(changed, caseTextOf(full)), changed);
  assert.equal(withText(lite, undefined), lite);
});

test("uma nota nova na cronologia, com o mesmo updatedAt, obriga a ler outra vez", () => {
  const noted = { ...lite, timelineCount: 2 } as CsCaseView;
  assert.equal(textIsCurrent(noted, caseTextOf(full)), false);
  assert.equal(withText(noted, caseTextOf(full)).lite, true);
});
