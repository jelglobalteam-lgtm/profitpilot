import assert from "node:assert/strict";
import { test } from "node:test";
import { groupOf, isEscalated, isPending } from "@/lib/cs-case-groups";
import { afterDecision, withDecisions, type LocalDecision } from "@/lib/cs-decision-view";
import { rejectionOf } from "@/lib/cs-escalation";
import type { CsCaseView } from "@/lib/cs-types";

const base = {
  id: "a", status: "para_aprovar", decision: null, updatedAt: "2026-12-30T10:00:00.000Z",
  proposedReply: "Buongiorno.", proposedReplyPt: "Bom dia.", managerNote: "", issueType: "outro",
  threat: null, compensation: null, decisionQuestion: "Confirme o envio.", miaNews: null, escalated: null,
} as unknown as CsCaseView;

test("aprovar tira logo o caso dos pendentes", () => {
  assert.equal(isPending(base), true);
  const v = afterDecision(base, { decision: "aprovado" });
  assert.equal(groupOf(v), "aprovado");
  assert.equal(isPending(v), false);
});

test("um reembolso aprovado continua reembolso, um escalado passa a aprovado", () => {
  assert.equal(afterDecision({ ...base, status: "reembolso" }, { decision: "aprovado" }).status, "reembolso");
  const esc = afterDecision(base, { decision: "escalado", note: "ver" });
  assert.equal(isEscalated(esc), true);
  assert.equal(isEscalated(afterDecision({ ...base, status: "escalar" }, { decision: "escalado" })), true);
  const ok = afterDecision(esc, { decision: "aprovado" });
  assert.equal(groupOf(ok), "aprovado");
  assert.equal(isEscalated(ok), false);
});

test("com edição mostra o texto que segue e avisa que a tradução é antiga", () => {
  const v = afterDecision(base, { decision: "aprovado_com_edicao", editedReply: "Buonasera a lei." });
  assert.equal(v.proposedReply, "Buonasera a lei.");
  assert.notEqual(v.proposedReplyPt, base.proposedReplyPt);
});

test("só uma compensação confirmada por ele deixa de estar parada", () => {
  const comp = { kind: "reembolso", percent: 10, amount: 5, status: "confirmada", hold: "sem selo", negotiatedAt: null } as unknown as CsCaseView["compensation"];
  const held = { ...base, compensation: comp };
  assert.equal(afterDecision(held, { decision: "aprovado", confirmCompensation: true }).compensation?.hold, null);
  assert.equal(afterDecision(held, { decision: "aprovado" }).compensation?.hold, "sem selo");
});

test("não responder fecha o caso; rejeitar devolve-o à rotina", () => {
  assert.equal(groupOf(afterDecision(base, { decision: "nao_responder" })), "resolvido");
  assert.equal(groupOf(afterDecision(base, { decision: "rejeitado", note: "mudar" })), "rejeitado");
});

test("a decisão local vale só até chegar uma versão mais nova do caso", () => {
  const local = new Map<string, LocalDecision>([["a", { at: "2026-12-30T10:00:05.000Z", view: afterDecision(base, { decision: "aprovado" }) }]]);
  const now = withDecisions([base], local);
  assert.equal(now.cases[0].decision, "aprovado");
  assert.equal(now.active.has("a"), true);
  // Mudou depois de a página abrir, mas ainda antes da decisão: não a apaga.
  const older = withDecisions([{ ...base, updatedAt: "2026-12-30T10:00:03.000Z" }], local);
  assert.equal(older.cases[0].decision, "aprovado");
  const fresh = { ...base, updatedAt: "2026-12-30T10:00:05.000Z" };
  const later = withDecisions([fresh], local);
  assert.equal(later.cases[0], fresh);
  assert.equal(later.active.size, 0);
});

test("escalar logo a seguir a rejeitar mostra as duas ações sem esperar pela página", () => {
  const rejected = afterDecision(base, { decision: "rejeitado", note: "mudar" }, new Date("2027-01-02T09:00:00Z"));
  const both = afterDecision(rejected, { decision: "escalado", note: "ver" }, new Date("2027-01-02T09:00:10Z"));
  assert.deepEqual(rejectionOf(both), { at: "2027-01-02T09:00:00.000Z", note: "mudar" });
  assert.equal(both.escalated?.note, "ver");
  assert.equal(rejectionOf(afterDecision(base, { decision: "escalado", note: "ver" })), null);
});
