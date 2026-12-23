import { test } from "node:test";
import assert from "node:assert/strict";
import { sealCompensation } from "@/lib/approval-seal";
import { approvalPrint, compensationHold, storedCompensationSealed } from "@/lib/compensation-hold";
import { groupOf, isPending } from "@/lib/cs-case-groups";
import { pendingDecisions } from "@/lib/cs-pending-items";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const confirmedAt = new Date("2026-01-10T10:00:00Z");
const base = { kind: "reembolso_parcial", percent: 10, amount: 12.4, baseAmount: null, confirmedAt, status: "confirmada" };
const approvalSeal = sealCompensation({ caseId: "1", ...base });

test("confirmada na app não fica parada", () => {
  assert.equal(compensationHold("1", { ...base, approvalSeal }), null);
  // A rotina também escreve "reembolso"; é o mesmo tipo.
  assert.equal(compensationHold("1", { ...base, kind: "reembolso", approvalSeal }), null);
});

test("sem selo, ou mudada depois do sim, espera pelo Emanuel com o motivo", () => {
  assert.match(compensationHold("1", base)!, /não tem a sua aprovação/);
  assert.match(compensationHold("1", { ...base, approvalSeal: "" })!, /não tem a sua aprovação/);
  assert.match(compensationHold("1", { ...base, amount: 20, approvalSeal })!, /mudou depois/);
  assert.match(compensationHold("2", { ...base, approvalSeal })!, /mudou depois/);
});

test("só a confirmada pode ficar parada", () => {
  for (const status of ["proposta", "em_execucao", "executada", "falhada"]) assert.equal(compensationHold("1", { ...base, status }), null);
  assert.equal(compensationHold("1", null), null);
});

test("caso aprovado com a compensação parada volta aos Pendentes de si", () => {
  const c = { status: "para_aprovar", decision: "aprovado", proposedReply: "Gentile cliente, ...", issueType: "qualidade", threat: null } as const;
  assert.equal(isPending({ ...c, compensation: { hold: null } }), false);
  const held = { ...c, compensation: { hold: "motivo" } };
  assert.equal(groupOf(held), "para_aprovar");
  assert.equal(isPending(held), true);
  // Depois de enviado já não é uma aprovação por cumprir.
  assert.equal(isPending({ ...held, status: "a_aguardar_cliente" }), false);
});

test("Para decidir: compensações paradas numa linha própria, com o total e o motivo", () => {
  const empty = { cases: [], miaDrafts: [], outbox: [], counterOffers: [], invoiceMessages: [] };
  const a = { ref: "#1", amount: 12.4, reason: "Motivo A.", at: "2026-01-10T11:00:00Z" };
  const b = { ref: "#2", amount: 7, reason: "Motivo B.", at: "2026-01-10T10:00:00Z" };
  const two = pendingDecisions({ ...empty, heldCompensations: [a, b] }).items;
  assert.deepEqual(two.map((i) => [i.key, i.count, i.label.replace(/\s/g, " "), i.tab, i.oldestAt]), [["compensacoes", 2, "compensações paradas (19,40 €)", "casos", b.at]]);
  assert.deepEqual(two[0].details.map((d) => [d.ref, d.text.replace(/\s/g, " ")]), [["#2", "7,00 €. Motivo B."], ["#1", "12,40 €. Motivo A."]]);
  assert.equal(pendingDecisions({ ...empty, heldCompensations: [a] }).items[0].hint, "#1: Motivo A.");
});

test("aprovação dada antes dos selos: vale só para aquele caso, valor e hora", () => {
  const before = new Set([approvalPrint({ caseId: "1", ...base })]);
  assert.equal(storedCompensationSealed("1", base, before), true);
  assert.equal(storedCompensationSealed("1", { ...base, kind: "reembolso" }, before), true);
  for (const o of [{ amount: 13 }, { percent: 20 }, { confirmedAt: new Date(0) }, { kind: "credito" }, { approvalSeal: "outro" }])
    assert.equal(storedCompensationSealed("1", { ...base, ...o }, before), false);
  assert.equal(storedCompensationSealed("2", base, before), false);
  assert.equal(storedCompensationSealed("1", base), false);
});
