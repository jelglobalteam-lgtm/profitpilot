import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { MIA_MAX_SENDS, isMiaAsk, planMiaBatch, queuedMiaIds, sharedOrders } from "../src/lib/cs-mia-batch.ts";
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

describe("um pedido só pode estar num sítio", () => {
  const draft = msg({ status: "rascunho", textEn: "Order #9701: please cancel.", textPt: "Encomenda #9701: cancelar." });
  const other = msg({ status: "rascunho", textEn: "Order #9702: has it left?", textPt: "Encomenda #9702: já saiu?" });

  it("aprovado e por enviar sai da mensagem junta, mesmo que apareça um pedido novo", () => {
    for (const status of ["por_aprovar", "aprovada", "a_enviar", "por_confirmar", "falhou"]) {
      const q = queuedMiaIds([{ status, miaMessageIds: [draft.id] }]);
      assert.deepEqual(planMiaBatch([draft, other], NOW, q).fresh, [other], status);
    }
  });

  it("cancelada na fila: o pedido volta à mensagem junta", () => {
    const q = queuedMiaIds([{ status: "cancelada", miaMessageIds: [draft.id] }, { status: "enviada", miaMessageIds: [other.id] }]);
    assert.deepEqual(planMiaBatch([draft, other], NOW, q).fresh, [draft, other]);
  });

  it("lembrete na fila não volta como lembrete nem como pedido à espera, e a encomenda não é lembrada por outro", () => {
    const a = msg({ textEn: "Order #9703: any news?" });
    const b = msg({ textEn: "Order #9703: which carrier?" });
    const p = planMiaBatch([a, b], NOW, new Set([a.id]));
    assert.deepEqual([p.reminders, p.held], [[], []]);
    assert.deepEqual(p.waiting, [b]);
  });

  it("avisa das encomendas citadas noutra mensagem", () => {
    assert.deepEqual(sharedOrders("Order #9701 and #9702, #9701", ["Hi Mia, #9701", ""]), ["9701"]);
    assert.deepEqual(sharedOrders("Order #9701", ["#97011"]), []);
  });
});

describe("isMiaAsk", () => {
  it("um rascunho gravado como «pedido» é nosso; o que se recebe da Mia não", () => {
    assert.equal(isMiaAsk({ direction: "pedido", status: "rascunho", textEn: "Hi Mia" }), true);
    assert.equal(isMiaAsk({ direction: "pedido", status: "respondida", textEn: "Hi Mia" }), true);
    assert.equal(isMiaAsk({ direction: "pedido", status: "respondida", textEn: "" }), false);
    assert.equal(isMiaAsk({ direction: "pergunta", status: "respondida" }), true);
  });
});
