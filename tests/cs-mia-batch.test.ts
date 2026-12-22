import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIA_MAX_SENDS, planMiaBatch } from "../src/lib/cs-mia-batch.ts";
import type { CsMiaMessageView } from "../src/lib/cs-types.ts";

const NOW = new Date("2026-12-19T12:00:00Z").getTime();
const OLD = "2026-12-18T10:00:00.000Z"; // mais de 18 h
const RECENT = "2026-12-19T08:00:00.000Z";

let n = 0;
function msg(over: Partial<CsMiaMessageView> = {}): CsMiaMessageView {
  n++;
  return {
    id: `m${n}`,
    direction: "pergunta",
    status: "enviada",
    caseId: null,
    textPt: `pedido ${n}`,
    textEn: "Order #1340: has the parcel left the warehouse?",
    reply: "",
    followUp: "",
    sentCount: 1,
    reviewed: true,
    replyReviewed: null,
    createdAt: OLD,
    updatedAt: OLD,
    ...over,
  };
}

describe("planMiaBatch", () => {
  it("lembra um pedido enviado há mais de 18 h e junta os rascunhos", () => {
    const draft = msg({ status: "rascunho", textEn: "Order #1649: please cancel." });
    const old = msg();
    const p = planMiaBatch([draft, old], NOW);
    assert.deepEqual(p.fresh, [draft]);
    assert.deepEqual(p.reminders, [old]);
    assert.deepEqual(p.held, []);
  });

  it("não lembra antes das 18 h", () => {
    const p = planMiaBatch([msg({ updatedAt: RECENT })], NOW);
    assert.equal(p.reminders.length, 0);
    assert.equal(p.waiting.length, 1);
  });

  it(`ao ${MIA_MAX_SENDS}.º envio deixa de lembrar e mostra o motivo`, () => {
    const p = planMiaBatch([msg({ sentCount: MIA_MAX_SENDS })], NOW);
    assert.equal(p.reminders.length, 0);
    assert.match(p.held[0].why, /sem resposta definitiva/);
    assert.equal(p.held[0].forUser, true);
  });

  it("um lembrete sem número de encomenda nem ligação não segue", () => {
    const m = msg({ followUp: "Hi Mia, thank you for the update. Could you confirm the parcel left the warehouse?" });
    const p = planMiaBatch([m], NOW);
    assert.equal(p.reminders.length, 0);
    assert.match(p.held[0].why, /não diz a encomenda/);
    assert.equal(p.held[0].forUser, false);
  });

  it("aceita um lembrete de produto com a ligação", () => {
    const m = msg({ textEn: "Size chart for https://riva-sylt.it/products/x please", followUp: "" });
    assert.equal(planMiaBatch([m], NOW).reminders.length, 1);
  });

  it("pedidos antigos sem contagem (0) continuam a ser lembrados", () => {
    assert.equal(planMiaBatch([msg({ sentCount: 0 })], NOW).reminders.length, 1);
  });

  it("não repete uma encomenda que já está num rascunho novo", () => {
    const draft = msg({ status: "rascunho", textEn: "Order #1340: new question." });
    const p = planMiaBatch([draft, msg()], NOW);
    assert.equal(p.reminders.length, 0);
    assert.equal(p.waiting.length, 1);
  });
});
