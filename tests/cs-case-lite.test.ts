import assert from "node:assert/strict";
import { test } from "node:test";
import { caseTextOf, coversPage, isLite, textIsCurrent, withOlder, withText } from "@/lib/cs-case-lite";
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

const at = (id: string, updatedAt: string, note = "") => ({ id, updatedAt, note });

test("os resolvidos que chegam depois entram no lugar deles, sem repetir", () => {
  const page = [at("a", "2026-12-30T10:00:00.000Z"), at("b", "2026-12-28T10:00:00.000Z", "página")];
  const older = [at("b", "2026-12-28T10:00:00.000Z", "à parte"), at("c", "2026-12-29T10:00:00.000Z"), at("d", "2026-12-01T10:00:00.000Z")];
  const all = withOlder(page, older);
  assert.deepEqual(all.map((c) => c.id), ["a", "c", "b", "d"]);
  assert.equal(all[2].note, "página");
});

test("um caso reaberto mostra-se como a página o traz, mesmo com uma leitura antiga dos resolvidos", () => {
  const all = withOlder([at("d", "2026-12-30T10:00:00.000Z", "reaberto")], [at("d", "2026-12-01T10:00:00.000Z", "resolvido")]);
  assert.deepEqual(all.map((c) => c.note), ["reaberto"]);
});

test("uma leitura de outra conta, ou antiga demais, não serve esta página", () => {
  const page = { workspaceId: "w", olderBefore: "2026-12-28T10:00:00.000Z" };
  const read = { workspaceId: "w", before: "2026-12-29T10:00:00.000Z", cases: [] };
  assert.equal(coversPage(read, page), true);
  assert.equal(coversPage(null, page), false);
  assert.equal(coversPage({ ...read, workspaceId: "x" }, page), false);
  assert.equal(coversPage({ ...read, before: "2026-12-28T09:00:00.000Z" }, page), false);
});
