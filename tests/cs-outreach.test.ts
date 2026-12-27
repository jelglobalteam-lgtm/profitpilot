import { test } from "node:test";
import assert from "node:assert/strict";
import { outreachSince, outreachOf, type OutreachInput } from "@/lib/cs-outreach";

const client = { at: "2026-12-01T09:00:00Z", role: "cliente", summary: "1.º email: pergunta quando chega.", emailPt: "Quando chega?" };
const answer = { at: "2026-12-02T10:00:00Z", role: "nos", summary: "Resposta aprovada enviada pela ligação de email.", emailPt: "Enviamos o rastreio quando houver." };
const note = (summary: string, at = "2026-12-10T12:00:00Z") => ({ at, summary });
const base: OutreachInput = {
  status: "para_aprovar",
  proposedReply: "Gentile cliente, https://loja.example/apps/parcelpanel",
  proposedReplyPt: "Caro cliente, segue o rastreio.",
  timeline: [client, answer, note("Rotina X 10/12 12:00: expedida a 09/12, em trânsito. Seguimento (3e). Para aprovar.")],
  customerWrote: true,
  lastCustomerAt: client.at,
  followUpProposedAt: "2026-12-10T12:00:00Z",
};

test("seguimento prometido: diz o motivo, quando respondemos e o texto dessa resposta", () => {
  const o = outreachOf(base);
  assert.equal(o?.kind, "expedida");
  assert.equal(o?.answeredAt, answer.at);
  assert.equal(o?.answer?.pt, answer.emailPt);
  assert.equal(o?.promised, true);
  assert.equal(o?.note, "Expedida a 09/12, em trânsito.");
});

test("proposta que responde a um email do cliente não é iniciativa nossa", () => {
  assert.equal(outreachOf({ ...base, timeline: [client], lastCustomerAt: client.at }), null);
  const later = { ...client, at: "2026-12-05T09:00:00Z" };
  assert.equal(outreachOf({ ...base, timeline: [client, answer, later, note("Rotina: proposta. Para aprovar.")], lastCustomerAt: later.at }), null);
  // Só o campo do caso sabe do email novo.
  assert.equal(outreachOf({ ...base, lastCustomerAt: "2026-12-09T09:00:00Z" }), null);
});

test("email do cliente que chegou enquanto a resposta saía continua por responder", () => {
  const crossed = { ...client, at: "2026-12-02T09:58:00Z" };
  assert.equal(outreachOf({ ...base, timeline: [client, answer, crossed], lastCustomerAt: crossed.at }), null);
});

test("na dúvida (nota antiga fala de um formulário novo) não se diz que o cliente não escreveu", () => {
  assert.equal(outreachOf({ ...base, timeline: [client, answer, note("Novo formulário (09/12): ainda não recebeu. Resposta proposta.")] }), null);
});

test("entrega falhada num caso arquivado: motivo e reabertura", () => {
  const o = outreachOf({
    ...base,
    followUpProposedAt: null,
    timeline: [
      client,
      answer,
      note("Arquivado automaticamente: 10 dias sem resposta do cliente."),
      note("Rotina X 22/12 12:05: aviso de tentativa de entrega falhada; caso reaberto. Para aprovar.", "2026-12-22T12:05:00Z"),
      note("Proposta conferida pelo chefe", "2026-12-22T12:58:00Z"),
    ],
  });
  assert.equal(o?.kind, "entrega_falhada");
  assert.equal(o?.reopenedAt, "2026-12-22T12:05:00Z");
  assert.equal(o?.promised, false);
});

test("cortesia do cliente depois da nossa resposta não conta como email por responder", () => {
  const thanks = { at: "2026-12-03T09:00:00Z", role: "cliente", summary: "Email de cortesia do cliente: sem pergunta." };
  const o = outreachOf({ ...base, timeline: [client, answer, thanks, base.timeline[2]], lastCustomerAt: thanks.at });
  assert.equal(o?.courtesy, true);
});

test("uma nota sobre a Mia que fala de envios não conta como resposta enviada ao cliente", () => {
  const mia = { at: "2026-12-04T09:00:00Z", role: "mia", summary: "Mia 04/12: a 2.ª resposta enviada segue sem tabela." };
  assert.equal(outreachOf({ ...base, timeline: [client, mia, note("Rotina: proposta nova. Para aprovar.")] }), null);
});

test("«segue o rastreio» só quando a proposta o leva", () => {
  const o = outreachOf({ ...base, proposedReply: "Gentile cliente, ...", proposedReplyPt: "Caro cliente, ..." });
  assert.notEqual(o?.kind, "expedida");
});

test("primeiro contacto nosso, sem nenhum email do cliente: morada com erro", () => {
  const o = outreachOf({ ...base, customerWrote: false, followUpProposedAt: null, timeline: [note("Rotina: morada com erro no Shopify. Para aprovar.")] });
  assert.equal(o?.kind, "morada");
  assert.equal(o?.answer, null);
});

test("sem proposta ou caso fechado: nada a mostrar", () => {
  assert.equal(outreachOf({ ...base, status: "respondido" }), null);
  assert.equal(outreachOf({ ...base, proposedReply: "[Sem resposta proposta: falta a morada]" }), null);
});

test("outreachSince: conta da primeira proposta depois do nosso email, e não da nota mais recente", () => {
  const t = [
    { at: "2026-12-10T10:00:00.000Z", summary: "Resposta proposta. Para aprovar." },
    { at: "2026-12-11T10:00:00.000Z", summary: "Resposta aprovada enviada." },
    { at: "2026-12-20T10:00:00.000Z", summary: "Seguimento proposto." },
    { at: "2026-12-21T08:00:00.000Z", summary: "Pergunta de decisão refeita." },
  ];
  assert.equal(outreachSince(t, { at: t[3].at, answeredAt: t[1].at }), t[2].at);
  assert.equal(outreachSince([], { at: t[3].at, answeredAt: null }), t[3].at);
  assert.equal(outreachSince([], { at: null, answeredAt: null }), null);
});

test("o título é o do email por aprovar, e não o da 2.ª resposta que a nota diz já ter saído", () => {
  const timeline = [client, answer, note("Aviso na morada. A 2.ª resposta de cancelamento saiu primeiro (10/12 11:36); agora vai o pedido de morada. Para aprovar.")];
  assert.equal(outreachOf({ ...base, timeline, templateLabel: "Morada por confirmar (cliente já escreveu)" })?.kind, "morada");
  assert.notEqual(outreachOf({ ...base, timeline })?.kind, "cancelamento");
});

test("2.ª resposta de cancelamento por aprovar mantém o título", () => {
  const timeline = [client, answer, note("É a 2.ª resposta de cancelamento (atrasada). Para aprovar.")];
  assert.equal(outreachOf({ ...base, timeline, templateLabel: "Cancelamento: 2.ª resposta (já não é possível cancelar)" })?.kind, "cancelamento");
  assert.equal(outreachOf({ ...base, timeline })?.kind, "cancelamento");
});

test("devolução sem notícias do cliente não é uma novidade do envio, mesmo com a entrega na nota", () => {
  const timeline = [client, answer, note("10 dias sem resposta do cliente. Seguimento proposto. PrimeFlow: entregue a 10/12. Para aprovar.")];
  assert.equal(outreachOf({ ...base, timeline, templateLabel: "Devolução autorizada sem notícias do cliente: pedir o rastreio" })?.kind, "sem_resposta");
});
