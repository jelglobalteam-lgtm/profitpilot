import { test } from "node:test";
import assert from "node:assert/strict";
import { groupOf, isAddress, isPending, isThreat } from "@/lib/cs-case-groups";

const threat = { at: "2026-12-20T10:00:00Z", text: "Ameaça de contestar o pagamento." };
const base = { proposedReply: "Gentile cliente, ...", decision: null, threat: null, issueType: "qualidade" } as const;

test("ameaça de chargeback já aprovada sai do filtro e dos pendentes", () => {
  const c = { ...base, threat, status: "para_aprovar", decision: "aprovado" } as const;
  assert.equal(groupOf(c), "aprovado");
  assert.equal(isPending(c), false);
  assert.equal(isThreat(c), false);
  assert.equal(isThreat({ ...c, status: "a_aguardar_cliente" }), false);
  assert.equal(isThreat({ ...c, decision: "aprovado_com_edicao" }), false);
});

test("ameaça de chargeback por aprovar continua no filtro", () => {
  assert.equal(isThreat({ ...base, threat, status: "para_aprovar" }), true);
  assert.equal(isThreat({ ...base, threat, status: "escalar" }), true);
  assert.equal(isThreat({ ...base, status: "para_aprovar" }), false);
});

test("morada aprovada ou à espera do cliente/fornecedor sai do filtro Moradas", () => {
  const m = { ...base, issueType: "alteracao_morada" } as const;
  assert.equal(isAddress({ ...m, status: "para_aprovar" }), true);
  assert.equal(isAddress({ ...m, status: "para_aprovar", decision: "aprovado" }), false);
  assert.equal(isAddress({ ...m, status: "a_aguardar_cliente", decision: "aprovado" }), false);
  assert.equal(isAddress({ ...m, status: "a_aguardar_fornecedor", decision: "aprovado" }), false);
  assert.equal(isAddress({ ...m, status: "a_aguardar_cliente" }), false);
  assert.equal(isAddress({ ...m, status: "para_aprovar", proposedReply: "[Sem resposta proposta: falta a morada]" }), false);
});
