import { test } from "node:test";
import assert from "node:assert/strict";
import { sealReply } from "@/lib/approval-seal";
import { groupOf, isPending } from "@/lib/cs-case-groups";
import { replyHold, storedReplySealed } from "@/lib/reply-hold";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const decidedAt = new Date("2026-01-10T10:00:00Z");
const row = { _id: "1", store: "rivasylt-it", status: "para_aprovar", decision: "aprovado", decidedAt, proposedReply: "Gentile cliente, ...", customerEmail: "cliente@example.com" };
const replySeal = sealReply({ caseId: "1", reply: row.proposedReply, customerEmail: row.customerEmail, store: row.store, moneyChoice: "", decidedAt });

test("aprovado na app: o email segue", () => {
  assert.equal(storedReplySealed({ ...row, replySeal }), true);
  assert.equal(replyHold({ ...row, replySeal }), null);
});

test("aprovado diretamente na base de dados: não sai, e o motivo diz o que fazer", () => {
  for (const seal of [undefined, "", "a".repeat(64)]) assert.equal(storedReplySealed({ ...row, replySeal: seal }), false);
  assert.match(replyHold(row)!, /não foi feita na app.*aprove outra vez/);
});

test("mudar o texto, o cliente, a loja, a data ou copiar o selo de outro caso invalida a aprovação", () => {
  for (const change of [
    { proposedReply: "Gentile cliente, ... " },
    { customerEmail: "outro@example.com" },
    { store: "essenza-vera" },
    { decidedAt: new Date("2026-01-10T10:00:01Z") },
    { _id: "2" },
    // Marcar na base de dados que o email pode sair sem a devolução também o retém.
    { moneyChoice: "ja:x" },
  ]) assert.match(replyHold({ ...row, replySeal, ...change })!, /mudaram depois de aprovar/, JSON.stringify(change));
});

test("se a devolução que ele viu desaparecer do caso, pede-se nova aprovação", () => {
  for (const moneyChoice of ["espera", "ja:reembolso_parcial|10||5"]) {
    const waiting = { ...row, moneyChoice, replySeal: sealReply({ caseId: "1", reply: row.proposedReply, customerEmail: row.customerEmail, store: row.store, moneyChoice, decidedAt }) };
    assert.equal(replyHold({ ...waiting, compensation: { status: "proposta" } }), null);
    assert.match(replyHold({ ...waiting, compensation: null })!, /já lá não está.*aprove outra vez/);
  }
});

test("só uma aprovação por enviar fica à espera dele, e volta aos Pendentes", () => {
  for (const change of [{ decision: null }, { decision: "rejeitado" }, { status: "a_aguardar_cliente" }, { status: "resolvido" }]) assert.equal(replyHold({ ...row, ...change }), null);
  const c = { status: "para_aprovar", decision: "aprovado", proposedReply: "x", issueType: "qualidade", threat: null } as const;
  assert.equal(isPending({ ...c, replyHold: null }), false);
  assert.equal(groupOf({ ...c, replyHold: "motivo" }), "para_aprovar");
});
