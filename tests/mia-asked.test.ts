import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { ASKED_LATE_MS, askedHash, canRestore, droppedFrom, heldSince, newOrders, sameSubject, subjects, uncompared, type AskedItem, type GroupMessage } from "@/lib/mia-asked-core";
import { askedFindings } from "@/lib/failure-checks-core";
import { pendingDecisions } from "@/lib/cs-pending-items";
import { miaToApprove } from "@/lib/mia-panel-data";
import { toolRunsWhilePaused } from "@/lib/automation-pause-core";

// Dados inventados, com a forma dos reais.
const at = (h: number) => new Date(Date.UTC(2026, 0, 10, 0) + h * 3_600_000);
const item = (over: Partial<AskedItem> = {}): AskedItem => ({
  key: "m:1",
  text: "Order #9001: please send the photo of the delivery.",
  textPt: "Encomenda #9001: envie a fotografia da entrega.",
  reminder: false,
  readyAt: at(10),
  createdAt: at(10),
  sentAt: null,
  carriedBy: [],
  check: null,
  ...over,
});
const msg = (h: number, text: string, over: Partial<GroupMessage> = {}): GroupMessage => ({ id: `g${h}`, msgId: `g${h}`, at: at(h), seenAt: at(h), from: "JEL", text, ...over });
const checked = (i: AskedItem, until: Date, when = until): AskedItem => ({ ...i, check: { until, at: when, hash: askedHash(i) } });
const ids = (i: AskedItem, g: GroupMessage[]) => uncompared(i, g).map((m) => m.id);

describe("de que fala um pedido", () => {
  it("encomendas com # e com a letra da parte, rastreios e, sem eles, produtos", () => {
    assert.deepEqual(subjects("#9001 and 9002-B").orders, ["9001", "9002"]);
    assert.deepEqual(subjects("Parcel AB12345678901 is stuck").tracking, ["AB12345678901"]);
    assert.deepEqual(subjects("https://example.com/products/blue-coat?variant=123456789012"), { orders: [], tracking: [], products: ["blue-coat"] });
  });

  it("um texto guardado como lista, vazio ou em falta não parte nada", () => {
    assert.deepEqual(subjects(["#9001", "#9002"]).orders, ["9001", "9002"]);
    for (const v of [null, undefined, [], ""]) assert.deepEqual(subjects(v).orders, []);
  });

  it("à mão escreve-se a encomenda sem #, mas um número maior não é a mesma", () => {
    const s = subjects("#9001");
    assert.ok(sameSubject(s, "hi, any news about 9001?"));
    assert.ok(sameSubject(s, "9001-B please"));
    assert.ok(!sameSubject(s, "order 19001"));
    assert.ok(!sameSubject(s, "order 90012"));
  });
});

describe("o que tem de esperar pela comparação", () => {
  it("escrita antes do rascunho, sobre a mesma encomenda e nunca comparada: espera", () => {
    assert.deepEqual(ids(item(), [msg(8, "9001 photo pls"), msg(9, "9005 photo pls")]), ["g8"]);
  });

  it("a mesma encomenda com outra pergunta também espera: quem decide é a comparação", () => {
    assert.deepEqual(ids(item(), [msg(11, "#9001 what is the size?")]), ["g11"]);
  });

  it("mensagens de há mais de 72 horas não seguram um rascunho novo", () => {
    assert.deepEqual(ids(item({ createdAt: at(100) }), [msg(20, "#9001 photo")]), []);
  });

  it("depois de comparado segue, e só volta a esperar por uma mensagem mais recente", () => {
    const i = checked(item(), at(12));
    assert.deepEqual(ids(i, [msg(11, "#9001 photo")]), []);
    assert.deepEqual(ids(i, [msg(11, "#9001 photo"), msg(13, "#9001 again")]), ["g13"]);
  });

  it("se o texto mudar, em inglês ou em português, a comparação deixa de valer", () => {
    const i = checked(item(), at(12));
    const g = [msg(11, "#9001 photo")];
    assert.deepEqual(ids({ ...i, text: `${i.text} And the size?` }, g), ["g11"]);
    assert.deepEqual(ids({ ...i, textPt: "Outro" }, g), ["g11"]);
  });

  it("uma mensagem antiga que a app só leu depois da comparação ainda conta", () => {
    assert.deepEqual(ids(checked(item(), at(12)), [msg(11, "#9001 photo", { seenAt: at(14) })]), ["g11"]);
  });

  it("um lembrete não espera pela mensagem que levou o próprio pedido, só pelo que se escreveu depois", () => {
    const i = item({ reminder: true, sentAt: at(20), carriedBy: ["g21"] });
    assert.deepEqual(ids(i, [msg(19, "#9001 photo"), msg(21, "#9001 photo"), msg(30, "#9001 any news?")]), ["g30"]);
  });

  it("sem encomenda, rastreio nem produto não há como segurar", () => {
    assert.deepEqual(ids(item({ text: "When do you close for the holidays?" }), [msg(11, "When do you close?")]), []);
  });

  it("espera desde que se conheceu a mensagem do grupo, nunca antes de o pedido existir", () => {
    assert.deepEqual(heldSince(item(), [msg(8, "#9001")]), at(10));
    assert.deepEqual(heldSince(item(), [msg(11, "#9001", { seenAt: at(12) })]), at(12));
    assert.deepEqual(heldSince(item(), [msg(11, "#9001", { seenAt: null })]), at(11));
  });
});

describe("pedido em parte e reposição", () => {
  it("o que falta não traz encomendas novas", () => {
    assert.deepEqual(newOrders("#9001 and #9002", "#9002"), []);
    assert.deepEqual(newOrders("#9001", "#9001 and #9003"), ["9003"]);
  });

  it("só ficam perguntados os pedidos cuja encomenda saiu do texto", () => {
    const linked = [{ id: "a", text: "#9001 photo" }, { id: "b", text: "#9002 size" }, { id: "c", text: "holidays?" }];
    assert.deepEqual(droppedFrom("#9002 size", linked), ["a"]);
  });

  it("repõe-se enquanto a Mia não respondeu e o pedido não seguiu", () => {
    assert.ok(canRestore("m:1", "ja_perguntado", "enviada", "rascunho"));
    assert.ok(!canRestore("m:1", "ja_perguntado", "respondida", "rascunho"));
    assert.ok(canRestore("m:1", "em_parte", "rascunho", "rascunho"));
    assert.ok(!canRestore("m:1", "em_parte", "enviada", "rascunho"));
    assert.ok(canRestore("f:1", "em_parte", "por_aprovar", "aprovada"));
    assert.ok(!canRestore("f:1", "reposto", "por_aprovar", "aprovada"));
  });
});

describe("à vista", () => {
  it("passa a falha só depois de uma hora à espera", () => {
    const now = at(20);
    const f = (ago: number | null) => askedFindings({ key: "f:1", text: "#9001 photo", since: ago === null ? null : new Date(now.getTime() - ago) }, now);
    assert.equal(f(null).length, 0);
    assert.equal(f(ASKED_LATE_MS).length, 0);
    assert.equal(f(ASKED_LATE_MS + 1).length, 1);
    assert.match(JSON.stringify(f(ASKED_LATE_MS + 1)), /#9001/);
  });

  it("o que está a conferir não conta como decisão do Emanuel", () => {
    const input = {
      cases: [],
      counterOffers: [],
      invoiceMessages: [],
      outbox: [{ id: "o1", status: "por_aprovar", reason: "Foto", text: "#9001", at: at(1).toISOString(), miaMessageIds: [] }],
      miaDrafts: [{ id: "d1", ref: "#9002", text: "#9002", at: at(1).toISOString() }],
    };
    const count = (held?: Set<string>) => JSON.stringify(pendingDecisions({ ...input, held })).match(/#900\d|Foto/g)?.length ?? 0;
    assert.ok(count() > 0);
    assert.equal(count(new Set(["f:o1", "m:d1"])), 0);
    assert.equal(miaToApprove([], [{ id: "o1", status: "por_aprovar", miaMessageIds: [] }], new Set(["f:o1"])), 0);
  });

  it("com «Parar tudo», ver o que falta conferir continua a funcionar; gravar não", () => {
    assert.ok(toolRunsWhilePaused("whatsapp_mia_check_pending"));
    assert.ok(!toolRunsWhilePaused("whatsapp_mia_check_save"));
    assert.ok(!toolRunsWhilePaused("whatsapp_team_check"));
  });
});
