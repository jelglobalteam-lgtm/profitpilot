import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askedHash, canRestore, uncompared, type AskedItem, type GroupMessage } from "@/lib/mia-asked-core";
import { staleQuestionFindings } from "@/lib/failure-checks-core";
import { aboutOrder, caseChanges, citedOrders, coversAll, heldReason, isMiaInvoice, lastChecked, mergeTracking, miaAfterQuestion, trackingChanges, type TrackedOrder } from "@/lib/mia-review-core";

// Dados inventados, com a forma dos reais.
const at = (h: number) => new Date(Date.UTC(2026, 0, 10) + h * 3_600_000);
const item = (over: Partial<AskedItem> = {}): AskedItem => ({
  key: "m:1",
  text: "Order #1001 (RivaSylt IT): is a new delivery booked?",
  textPt: "Encomenda #1001 (RivaSylt IT): há nova entrega marcada?",
  reminder: false,
  readyAt: at(10),
  createdAt: at(10),
  sentAt: null,
  carriedBy: [],
  check: null,
  ...over,
});
const mia = (h: number, text: string): GroupMessage => ({ id: `g${h}`, msgId: `g${h}`, at: at(h), seenAt: at(h), from: "Mia", text, kind: "mia" });
const checked = (i: AskedItem, h: number): AskedItem => ({ ...i, check: { until: at(h), at: at(h), hash: askedHash(i) } });
const ids = (i: AskedItem, g: GroupMessage[]) => uncompared(i, g).map((m) => m.id);

describe("a Mia escreveu sobre o pedido", () => {
  it("segura o pedido, com ou sem #, até ser revisto", () => {
    assert.deepEqual(ids(item(), [mia(11, "#1001 will be delivered tomorrow")]), ["g11"]);
    assert.deepEqual(ids(item(), [mia(11, "1001-A will be delivered tomorrow")]), ["g11"]);
    assert.deepEqual(ids(checked(item(), 12), [mia(11, "#1001 tomorrow")]), []);
    assert.deepEqual(ids(checked(item(), 12), [mia(11, "#1001 tomorrow"), mia(13, "#1001 delivered")]), ["g13"]);
  });

  it("não conta o que ela disse antes de o pedido existir, nem sobre outra encomenda", () => {
    assert.deepEqual(ids(item(), [mia(9, "#1001 failed"), mia(11, "#1002 delivered"), mia(12, "10011 delivered")]), []);
  });

  it("um texto novo volta a precisar de revisão", () => {
    assert.deepEqual(ids({ ...checked(item(), 12), text: "Order #1001 (RivaSylt IT): where is it?" }, [mia(11, "#1001 tomorrow")]), ["g11"]);
  });

  it("uma resposta que salta uma encomenda não fecha o pedido todo", () => {
    assert.ok(coversAll("#1001 and #1002", "#1001: shipped\n1002-A: shipped"));
    assert.ok(!coversAll("#1001 and #1002", "#1001: shipped"));
    assert.ok(isMiaInvoice("Invoice Number: X1 #1001"));
  });
});

describe("lembretes com texto próprio", () => {
  const i = item({ reminder: true, sentAt: at(5), followUp: true });
  it("esperam até alguém conferir o inglês com o português", () => {
    assert.deepEqual(ids(i, []), ["texto"]);
    assert.deepEqual(ids(checked(i, 12), []), []);
    assert.deepEqual(ids({ ...i, followUp: false }, []), []);
  });
});

describe("rastreio", () => {
  const read = (state: string, number = "1001-A") => ({ store: "rivasylt-it", order: "1001", parts: [{ number, state }] });
  const first = mergeTracking(undefined, read("Arrived"), at(9));

  it("a primeira leitura não é uma mudança; um evento novo é, e fica a hora em que se viu", () => {
    assert.equal(first.parts[0].changedAt, null);
    const moved = mergeTracking(first, read("Delivered"), at(11));
    assert.deepEqual(moved.parts[0], { number: "1001-A", state: "Delivered", before: "Arrived", changedAt: at(11) });
    assert.deepEqual(mergeTracking(moved, read("Delivered"), at(12)).parts[0].changedAt, at(11));
  });

  it("segura só os pedidos que falam dessa parte, até serem revistos", () => {
    const tracked: TrackedOrder[] = [mergeTracking(first, read("Delivered"), at(11))];
    const held = (i: AskedItem) => ids(i, trackingChanges(i.text, tracked));
    assert.deepEqual(held(item()), ["rastreio:1001-A"]);
    assert.deepEqual(held(checked(item(), 12)), []);
    assert.deepEqual(held(item({ text: "#1001-B (RivaSylt IT): where is it?" })), []);
    assert.deepEqual(held(item({ text: "#1001 (Marlow & Co): where is it?" })), []);
  });

  it("a loja vem do texto; sem ela não se adivinha", () => {
    assert.deepEqual(citedOrders("#1001-A (RivaSylt IT) and #1002 (Marlow & Co)").map((c) => `${c.store} ${c.order} ${c.parts}`), ["rivasylt-it 1001 A", "marlow-and-co 1002 "]);
    assert.deepEqual(citedOrders("All orders below are RivaSylt IT.\n1. #1001\n2. #1002").map((c) => c.store), ["rivasylt-it", "rivasylt-it"]);
    assert.deepEqual(citedOrders("#1001: any news?"), []);
  });
});

describe("caso e motivo", () => {
  it("o cliente voltar a escrever ou o caso fechar segura o pedido", () => {
    const c = caseChanges({ id: "c1", status: "resolvido", updatedAt: at(12), lastCustomerEmailAt: at(9) });
    assert.deepEqual(ids(item(), c), ["caso:c1:resolvido"]);
    assert.deepEqual(caseChanges({ id: "c1", status: "respondido", updatedAt: at(12), lastCustomerEmailAt: null }), []);
  });

  it("diz porquê, uma vez cada motivo", () => {
    assert.equal(heldReason([mia(1, "a"), mia(2, "b")]), "A Mia escreveu sobre isto depois de o pedido ser preparado.");
    assert.match(heldReason([{ ...mia(1, "a"), kind: undefined }]), /grupo/);
  });

  it("repõe-se um retirado ou corrigido enquanto nada mais mudou", () => {
    assert.ok(canRestore("m:1", "retirado", "respondida", "rascunho"));
    assert.ok(canRestore("m:1", "respondido", "respondida", "enviada"));
    assert.ok(canRestore("f:1", "retirado", "cancelada", "por_aprovar"));
    assert.ok(!canRestore("m:1", "retirado", "enviada", "rascunho"));
    assert.ok(canRestore("m:1", "corrigido", "rascunho", "rascunho"));
    assert.ok(!canRestore("f:1", "corrigido", "enviada", "por_aprovar"));
  });
});

describe("pergunta de decisão de um caso", () => {
  const c = { orderNumber: "#1001", question: "Reenviamos? A Mia ainda não respondeu.", decision: "", since: at(10) };
  const reply = "#1002: shipped\n#1001: we asked the carrier.\nWe are waiting.\n#1003: shipped";

  it("mostra só o que a Mia disse sobre a encomenda, se foi depois da pergunta", () => {
    assert.equal(miaAfterQuestion(c, [mia(11, reply)])?.text, "#1001: we asked the carrier.\nWe are waiting.");
    assert.equal(miaAfterQuestion(c, [mia(9, reply)]), null);
    assert.equal(miaAfterQuestion({ ...c, orderNumber: "#1009" }, [mia(11, reply)]), null);
    assert.equal(aboutOrder("no number here", ["1001"]), "no number here");
  });

  it("uma mensagem escrita antes mas só lida depois também conta", () => {
    assert.ok(miaAfterQuestion(c, [{ ...mia(9, reply), seenAt: at(11) }]));
  });

  it("uma mensagem nova não recomeça a contagem do tempo por conferir", () => {
    const news = miaAfterQuestion(c, [mia(11, reply), mia(20, "#1001: still waiting")]);
    assert.equal(news?.text, "#1001: still waiting");
    assert.equal(news?.readAt, at(11).toISOString());
  });

  it("a conferência do chefe conta se foi depois da mensagem, nunca com uma hora no futuro", () => {
    const entry = (h: number, summary: string) => ({ at: at(h), summary });
    const checked = lastChecked([entry(12, "Proposta revista pelo chefe: nada mudou."), entry(13, "Mia: a proposta mantém-se."), entry(30, "Proposta conferida pelo chefe")], at(14));
    assert.deepEqual(checked, at(12));
    assert.equal(miaAfterQuestion({ ...c, since: checked }, [mia(11, reply)]), null);
    assert.ok(miaAfterQuestion({ ...c, since: checked }, [mia(13, reply)]));
    assert.equal(lastChecked([entry(12, "Rotina: proposta para aprovar.")], at(14)), null);
  });

  it("não avisa num caso já decidido ou sem pergunta", () => {
    assert.equal(miaAfterQuestion({ ...c, decision: "aprovado" }, [mia(11, reply)]), null);
    assert.equal(miaAfterQuestion({ ...c, question: " " }, [mia(11, reply)]), null);
  });

  it("ao fim de duas horas e meia conta como falha", () => {
    const q = { id: "c1", orderNumber: "#1001", store: "rivasylt-it", miaAt: at(11) };
    assert.equal(staleQuestionFindings(q, at(13)).length, 0);
    assert.equal(staleQuestionFindings(q, at(14)).length, 1);
    // A resposta que chegou de noite só se trata a partir das 7:00.
    assert.equal(staleQuestionFindings({ ...q, miaAt: at(2) }, at(9)).length, 0);
    assert.equal(staleQuestionFindings({ ...q, miaAt: at(2) }, at(10)).length, 1);
  });
});
