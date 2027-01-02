import { test } from "node:test";
import assert from "node:assert/strict";
import { escalationOf, noteWaiting, rejectionOf, sameOrder, stateBefore, beforeEscalation, type EscalationSource } from "@/lib/cs-escalation";
import { isEscalated, isPending, needsDecision } from "@/lib/cs-case-groups";
import { escalatedBlocker } from "@/lib/mail/case-auto-core";
import type { CsDecision, CsStatus } from "@/lib/cs-types";

const at = new Date("2026-12-30T10:00:00Z");
const after = new Date("2026-12-30T12:00:00Z");
const src = (x: Partial<EscalationSource> = {}): EscalationSource => ({ id: "a", store: "rivasylt-it", orderNumber: "#1001", ...x });
const marked = src({ escalation: { at, note: "Falar com a cliente", fromStatus: "para_aprovar" } });
const view = (x: Partial<EscalationSource> & { status?: CsStatus; decision?: CsDecision | null; decidedAt?: Date | null; proposedReply?: string }, sources = [marked]) => {
  const c = { ...src(), status: "para_aprovar" as CsStatus, decision: null as CsDecision | null, decidedAt: null, proposedReply: "Gentile cliente, ...", issueType: "qualidade" as const, threat: null, ...x };
  return { ...c, escalated: escalationOf(c, sources) };
};

test("a mesma encomenda: loja e número, com ou sem cardinal, e casos com várias encomendas", () => {
  assert.equal(sameOrder(src(), src({ id: "b", orderNumber: "1001" })), true);
  assert.equal(sameOrder(src(), src({ id: "b", orderNumber: "#1002, #1001" })), true);
  assert.equal(sameOrder(src(), src({ id: "b", store: "rivasylt-de" })), true, "as duas lojas RivaSylt são a mesma no Shopify");
  assert.equal(sameOrder(src(), src({ id: "b", store: "marlow-and-co" })), false, "o mesmo número noutra loja é outra encomenda");
  assert.equal(sameOrder(src(), src({ id: "b", orderNumber: `${src().orderNumber}0` })), false);
  assert.equal(sameOrder(src({ orderNumber: "" }), src({ id: "b", orderNumber: "" })), false, "sem encomenda, só o próprio caso");
});

test("o caso escalado fica nos escalados e nos pendentes", () => {
  const c = view({ ...marked, status: "escalar", decision: "escalado", decidedAt: at });
  assert.equal(c.escalated?.undecided, true);
  assert.equal(c.escalated?.note, "Falar com a cliente");
  assert.equal(isEscalated(c), true);
  assert.equal(isPending(c), true);
});

test("outro caso e um email novo da mesma encomenda ficam escalados; o de outra encomenda não", () => {
  const other = view({ id: "b" });
  assert.equal(other.escalated?.undecided, false);
  assert.equal(isEscalated(other), true);
  assert.equal(view({ id: "c", orderNumber: "#1002" }).escalated, null);
  // À espera do fornecedor leva a marca, mas não pede nada ao Emanuel.
  const waiting = view({ id: "b", status: "a_aguardar_fornecedor" });
  assert.ok(waiting.escalated);
  assert.equal(isEscalated(waiting), false);
});

test("a rotina muda o estado ou limpa a decisão: continua escalado até ele decidir", () => {
  assert.equal(isEscalated(view({ ...marked, status: "para_aprovar", decision: null, decidedAt: at })), true);
  assert.equal(isEscalated(view({ ...marked, status: "a_aguardar_fornecedor", decision: null, decidedAt: at })), true);
  assert.equal(isEscalated(view({ ...marked, status: "para_aprovar", decision: null, decidedAt: at, proposedReply: "[Sem resposta proposta: ler]" })), true);
});

test("a Mia escreveu entretanto: sai dos pendentes até se conferir, mas o caso escalado não sai da vista dele", () => {
  const c = { ...view({ ...marked, status: "para_aprovar", decision: null, decidedAt: at }), miaNews: { at: after.toISOString(), from: "Mia", text: "#1001 sent" } };
  assert.equal(isPending(c), false);
  assert.equal(isEscalated(c), true);
  assert.equal(isEscalated({ ...view({ id: "b" }), miaNews: c.miaNews }), true, "vale também para os outros casos da encomenda");
});

test("depois de decidido sai da lista; se o cliente voltar a escrever, volta com a marca", () => {
  assert.equal(isEscalated(view({ ...marked, decision: "aprovado", decidedAt: after })), false);
  assert.equal(isEscalated(view({ ...marked, status: "a_aguardar_cliente", decidedAt: after })), false);
  assert.equal(isEscalated(view({ ...marked, status: "para_aprovar", decidedAt: after })), true);
});

test("fechado não aparece nem mostra a marca, mas a encomenda continua escalada nos outros casos", () => {
  for (const status of ["resolvido", "respondido"] as const) {
    const c = view({ ...marked, status, decision: "escalado", decidedAt: at });
    assert.equal(c.escalated, null);
    assert.equal(isEscalated(c), false);
  }
  assert.equal(isEscalated(view({ id: "b" }, [marked])), true);
});

test("ao retirar a marca, o caso volta ao que era, com a rejeição e a nota que tinha", () => {
  assert.equal(stateBefore({ at, fromStatus: "escalar" }).status, "escalar");
  assert.equal(stateBefore({ at, fromStatus: "reembolso" }).status, "reembolso");
  assert.deepEqual(stateBefore({ at }), { status: "para_aprovar", decision: null, decidedAt: null, decidedBy: null, managerNote: "" });
  const rejected = { status: "para_aprovar", decision: "rejeitado", decidedAt: at, decidedBy: "u", managerNote: "Oferecer menos" };
  assert.deepEqual(stateBefore({ at: after, ...beforeEscalation(rejected) }), rejected);
  const again = { status: "escalar", decision: "escalado", escalation: { at: after, ...beforeEscalation(rejected) } };
  assert.deepEqual(beforeEscalation(again), beforeEscalation(rejected), "escalar outra vez não perde o que estava guardado");
});

test("nada sai sem aprovação numa encomenda escalada", () => {
  assert.match(escalatedBlocker({ escalated: true })!, /escalado/);
  assert.equal(escalatedBlocker({}), null);
});

test("o estado «escalar» gravado pela rotina não é um caso escalado: fica nos pendentes, e só o botão o escala", () => {
  const c = view({ id: "r", status: "escalar" }, []);
  assert.equal(c.escalated, null);
  assert.equal(isEscalated(c), false);
  assert.equal(isPending(c), true);
  const own = src({ id: "r", escalation: { at, note: "", ...beforeEscalation({ status: "escalar" }) } });
  assert.equal(isEscalated(view({ ...own, status: "escalar", decision: "escalado", decidedAt: at }, [own])), true);
  const back = view({ id: "r", ...stateBefore(own.escalation) }, []);
  assert.equal(back.status, "escalar", "ao retirar volta ao estado que a rotina tinha gravado, que não envia nada sozinho");
  assert.equal(isEscalated(back), false);
  assert.equal(isPending(back), true);
});

test("o filtro «Precisa de decisão» conta os pendentes que mostram essa etiqueta, menos os escalados", () => {
  const c = view({ id: "r", status: "escalar" }, []);
  assert.equal(needsDecision({ ...c, classification: "amarelo" }), true);
  const red = view({ id: "s" }, []);
  assert.equal(needsDecision({ ...red, classification: "vermelho" }), true);
  assert.equal(needsDecision({ ...red, classification: "verde" }), false);
  assert.equal(needsDecision({ ...view({ id: "t" }), classification: "vermelho" }), false, "da encomenda escalada");
  assert.equal(needsDecision({ ...red, status: "respondido", classification: "vermelho" }), false);
});

test("rejeitado e depois escalado: a rejeição continua à vista, com a nota e a hora, até a rotina escrever outra resposta", () => {
  const own = src({ escalation: { at: after, note: "Oferecer menos", ...beforeEscalation({ status: "para_aprovar", decision: "rejeitado", decidedAt: at, managerNote: "Oferecer menos" }) } });
  const c = { ...view({ ...own, status: "escalar", decision: "escalado", decidedAt: after }, [own]), managerNote: "Oferecer menos" };
  assert.deepEqual(rejectionOf(c), { at: at.toISOString(), note: "Oferecer menos" });
  assert.equal(c.escalated?.at, after.toISOString());
  assert.equal(noteWaiting(c), true);
  const redone = { ...view({ ...own, status: "para_aprovar", decision: null, decidedAt: after }, [own]), managerNote: "Oferecer menos" };
  assert.equal(rejectionOf(redone), null);
  assert.equal(noteWaiting(redone), false);
  assert.equal(isEscalated(redone), true, "a nota tratada não o tira dos escalados");
});

test("escalado e depois rejeitado também mostra as duas; só escalado, ou só rejeitado, não", () => {
  const c = { ...view({ ...marked, decision: "rejeitado", decidedAt: after }), decidedAt: after.toISOString(), managerNote: "Mudar o tom" };
  assert.deepEqual(rejectionOf(c), { at: after.toISOString(), note: "Mudar o tom" });
  assert.equal(rejectionOf({ ...view({ ...marked, status: "escalar", decision: "escalado", decidedAt: at }), decidedAt: at.toISOString(), managerNote: "Falar com a cliente" }), null);
  assert.equal(rejectionOf({ ...view({ id: "z", decision: "rejeitado" }, []), decidedAt: null, managerNote: "x" }), null);
});
