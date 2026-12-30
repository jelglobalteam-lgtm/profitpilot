import { test } from "node:test";
import assert from "node:assert/strict";
import { groupOf, isAddress, isCancellation, isPending, isThreat } from "@/lib/cs-case-groups";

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

test("cancelamento já respondido, à espera do cliente ou do fornecedor, sai do filtro Cancelamentos", () => {
  const k = { ...base, issueType: "cancelamento" } as const;
  assert.equal(isCancellation({ ...k, status: "para_aprovar" }), true);
  assert.equal(isCancellation({ ...k, status: "escalar" }), true);
  assert.equal(isCancellation({ ...k, status: "a_aguardar_fornecedor", proposedReply: "" }), false);
  assert.equal(isCancellation({ ...k, status: "a_aguardar_cliente" }), false);
  assert.equal(groupOf({ ...k, status: "a_aguardar_fornecedor" }), "a_aguardar_fornecedor");
  assert.equal(isCancellation({ ...k, status: "para_aprovar", decision: "aprovado" }), false);
  assert.equal(isCancellation({ ...k, status: "para_aprovar", decision: "aprovado", compensation: { hold: "confirmar o valor" } }), true);
  assert.equal(isCancellation({ ...k, status: "para_aprovar", proposedReply: "[Sem resposta proposta: falta ler a encomenda]" }), false);
  assert.equal(isCancellation({ ...k, status: "resolvido" }), false);
  assert.equal(isCancellation({ ...base, status: "para_aprovar" }), false);
});

test("a Mia escreveu depois: o caso sai dos pendentes e dos temas até ser conferido", () => {
  const miaNews = { at: "2026-12-20T10:00:00Z", from: "Mia", text: "#1001: returned" };
  const c = { ...base, threat, issueType: "cancelamento", status: "para_aprovar", miaNews } as const;
  assert.equal(groupOf(c), "conferir");
  assert.equal(isPending(c), false);
  assert.equal(isThreat(c), false);
  assert.equal(isCancellation(c), false);
  assert.equal(isPending({ ...c, miaNews: null }), true);
  assert.equal(groupOf({ ...c, status: "escalar" }), "conferir");
  // Já decidido, à espera, sem proposta ou com prazo do banco: fica como estava.
  assert.equal(groupOf({ ...c, decision: "aprovado" }), "aprovado");
  assert.equal(groupOf({ ...c, status: "a_aguardar_fornecedor" }), "a_aguardar_fornecedor");
  assert.equal(groupOf({ ...c, proposedReply: "[Sem resposta proposta: falta ler]" }), "rotina");
  assert.equal(isPending({ ...c, status: "escalar", decisionQuestion: "ESTORNO: submeter as provas até 24/12." }), true);
  assert.equal(isPending({ ...c, decisionQuestion: "Há uma contestação no PayPal." }), true);
});
