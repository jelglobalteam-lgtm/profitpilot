import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { keepsStatusWhenMiaAsked, miaAskedEntry } from "../src/lib/cs-mia-sent-core.ts";

const at = (h: number) => new Date(Date.UTC(2026, 11, 22, h));
const REPLY = "Gentile cliente, la ringraziamo per il suo messaggio.";
const base = { status: "para_aprovar", decision: null, decidedAt: null, proposedReply: REPLY, decisionQuestion: "", sendState: null };

describe("pedido enviado à Mia: estado do caso", () => {
  it("fica onde está com uma resposta aprovada por enviar", () => {
    const c = { ...base, decision: "aprovado", decidedAt: at(21) };
    assert.equal(keepsStatusWhenMiaAsked(c), true);
    assert.equal(keepsStatusWhenMiaAsked({ ...c, status: "reembolso", decision: "aprovado_com_edicao" }), true);
    assert.equal(keepsStatusWhenMiaAsked({ ...c, sendState: { stage: "enviado", at: at(10) } }), true, "o envio é de uma aprovação anterior");
    assert.equal(keepsStatusWhenMiaAsked({ ...c, sendState: { stage: "a_enviar", at: at(22) } }), true);
  });

  it("fica onde está com uma proposta ou uma pergunta por decidir", () => {
    assert.equal(keepsStatusWhenMiaAsked(base), true);
    assert.equal(keepsStatusWhenMiaAsked({ ...base, status: "escalar", proposedReply: "", decisionQuestion: "Reenviar?" }), true);
  });

  it("passa a aguardar o fornecedor quando nada está por enviar ao cliente", () => {
    assert.equal(keepsStatusWhenMiaAsked({ ...base, decision: "aprovado", decidedAt: at(20), sendState: { stage: "enviado", at: at(21) } }), false);
    assert.equal(keepsStatusWhenMiaAsked({ ...base, proposedReply: "[Sem resposta proposta: à espera da Mia]" }), false);
    assert.equal(keepsStatusWhenMiaAsked({ ...base, proposedReply: "" }), false);
    assert.equal(keepsStatusWhenMiaAsked({ ...base, status: "a_aguardar_cliente", decision: "aprovado", decidedAt: at(20) }), false, "envio antigo, sem sendState");
  });

  it("a entrada na cronologia não se confunde com uma proposta nova", () => {
    assert.equal(miaAskedEntry("pelo WhatsApp", false), "Pedido enviado à Mia pelo WhatsApp. A aguardar resposta.");
    assert.doesNotMatch(miaAskedEntry("", true), /propost|reescrit|para aprovar/i);
  });
});
