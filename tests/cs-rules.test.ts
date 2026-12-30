import { test } from "node:test";
import assert from "node:assert/strict";
import { CS_PHASES, computeCsAlerts } from "@/lib/cs-rules";
import { timelineFacts } from "@/lib/cs-timeline-facts";
import type { CsCaseView, CsMiaMessageView } from "@/lib/cs-types";

const NOW = Date.parse("2026-12-22T12:00:00Z");
const ago = (hours: number) => new Date(NOW - hours * 3_600_000).toISOString();

/** Caso fictício: respondido há 20 dias, à espera do cliente. */
function fakeCase(over: Partial<CsCaseView> = {}): CsCaseView {
  return {
    id: "c1",
    status: "a_aguardar_cliente",
    issueType: "atraso",
    customerName: "Cliente Exemplo",
    customerEmail: "cliente@example.com",
    orderNumber: "#9001",
    timeline: [],
    timelineCount: 0,
    lastInAt: null,
    noReplyAt: null,
    proposedReply: "Gentile cliente, ...",
    decisionQuestion: "",
    decision: "aprovado",
    threat: null,
    lastSentAt: ago(48),
    lastCustomerAt: ago(72),
    customerWrote: true,
    promisedNews: null,
    ageDays: 20,
    openedAt: ago(480),
    createdAt: ago(480),
    updatedAt: ago(48),
    ...over,
  } as CsCaseView;
}

function fakeMia(over: Partial<CsMiaMessageView> = {}): CsMiaMessageView {
  return {
    id: "m1",
    direction: "pergunta",
    status: "enviada",
    caseId: null,
    textPt: "",
    textEn: "Order #9001-A: any news?",
    createdAt: ago(400),
    updatedAt: ago(72),
    ...over,
  } as CsMiaMessageView;
}

test("caso antigo já respondido não é alerta, por mais dias que tenha", () => {
  const r = computeCsAlerts([fakeCase({ ageDays: 60, openedAt: ago(1440) })], [], NOW);
  assert.deepEqual(r.yours, []);
  assert.deepEqual(r.routines, []);
  assert.equal(r.waitingCustomer, 1);
});

test("nenhum alerta nem fase manda reembolsar por contagem de dias", () => {
  const r = computeCsAlerts(
    [fakeCase({ ageDays: 60, lastSentAt: ago(700), lastCustomerAt: ago(720) }), fakeCase({ id: "c2", lastCustomerAt: ago(30) })],
    [fakeMia()],
    NOW,
  );
  for (const a of [...r.yours, ...r.routines]) assert.doesNotMatch(a.detail, /reembols/i);
  for (const p of CS_PHASES) assert.doesNotMatch(p.prazo + p.acao, /reembolsar agora|dia (8|10)/i);
});

test("o que já está pendente em «Casos» não se repete aqui", () => {
  const r = computeCsAlerts([fakeCase({ status: "para_aprovar", decision: null, decisionQuestion: "Aceita?" })], [], NOW);
  assert.equal(r.yours.length + r.routines.length + r.waitingCustomer, 0);
});

test("pergunta por responder num caso à espera do cliente ou da Mia é do Emanuel", () => {
  const cases = [fakeCase({ decisionQuestion: "Confirmar a morada?" }), fakeCase({ id: "c2", status: "a_aguardar_fornecedor", decisionQuestion: "Aceita o custo?" })];
  const r = computeCsAlerts(cases, [], NOW);
  assert.deepEqual(r.yours.map((a) => a.kind), ["pergunta", "pergunta"]);
  assert.equal(r.routines.length, 0);
});

test("cliente sem resposta há mais de 24 h fica com as rotinas; cortesia não conta", () => {
  const wrote = { lastSentAt: ago(100), lastCustomerAt: ago(30) };
  assert.equal(computeCsAlerts([fakeCase(wrote)], [], NOW).routines[0]?.kind, "sem_resposta");
  assert.equal(computeCsAlerts([fakeCase({ ...wrote, lastCustomerAt: ago(10) })], [], NOW).routines.length, 0);
  const noReplyAt = timelineFacts([{ at: ago(30), summary: "Email de cortesia (R6)." }]).noReplyAt!.toISOString();
  assert.equal(computeCsAlerts([fakeCase({ ...wrote, noReplyAt })], [], NOW).routines.length, 0);
});

test("notícias prometidas há mais de 48 h e silêncio de 10 dias são das rotinas", () => {
  assert.equal(computeCsAlerts([fakeCase({ promisedNews: "Falta: o resultado", lastSentAt: ago(50) })], [], NOW).routines[0]?.kind, "promessa");
  assert.equal(computeCsAlerts([fakeCase({ lastSentAt: ago(240), lastCustomerAt: ago(300) })], [], NOW).routines[0]?.kind, "arquivar");
});

test("pedido à Mia conta desde o último envio, e rascunhos não entram", () => {
  assert.equal(computeCsAlerts([], [fakeMia()], NOW).routines.length, 1);
  assert.equal(computeCsAlerts([], [fakeMia({ updatedAt: ago(5) })], NOW).routines.length, 0);
  assert.equal(computeCsAlerts([], [fakeMia({ status: "rascunho" })], NOW).routines.length, 0);
});

test("caso à espera da Mia sem nenhum pedido em aberto é assinalado às rotinas", () => {
  const c = fakeCase({ status: "a_aguardar_fornecedor", updatedAt: ago(60) });
  assert.equal(computeCsAlerts([c], [], NOW).routines[0]?.kind, "mia");
  assert.equal(computeCsAlerts([c], [fakeMia({ updatedAt: ago(5) })], NOW).routines.length, 0);
});
