import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { alreadyAsked, askedNotToShip, checkBeforeSend, dailyListMessage, listDay, listRef, listedPieces, listedToday, nightlyAlert, nightlyStarted, pastCutoff, planDailyList } from "@/lib/mia-daily-list";
import { miaApprovalBlocker } from "@/lib/cost-guard-core";
import { isJoinable } from "@/lib/mia-joint-message";
import { AUTO_SEND_DAILY_CAP, canAutoApprove } from "@/lib/whatsapp-outbox-core";
import { toPart, type Part } from "@/lib/primeflow/core";

// Dados inventados, com a forma dos reais.
const part = (number: string, over: { item?: string; status?: string; paid?: boolean; quote?: string; tracking?: string; refunded?: string; shipped?: string } = {}): Part =>
  toPart({
    status: over.status ?? "Processing",
    order_payment_status: over.paid === false ? "0" : "1",
    in_transit_date: over.shipped ?? "",
    line_item: { app_order_detail_number: number, product_title: over.item ?? "Casaco de teste", product_variant_title: "Default", quantity: "1", quote_price: over.quote ?? "10", refunded_amount: over.refunded ?? "0" },
    tracking: { airway_bill_number: over.tracking ?? "" },
  });
const plan = (...parts: Part[]) => planDailyList("rivasylt-it", parts);
const HEAD = "Here is today's list. Everything is paid, please keep items of the same order together:";
const TRACK = { status: "Waiting for tracking update", tracking: "4PX0000000001CN" };

describe("o que entra na lista", () => {
  it("uma peça por linha, por ordem, com as encomendas de uma só peça", () => {
    const r = plan(part("1002-A-1"), part("1001-B-1"), part("1001-A-10"), part("1001-A-2"));
    assert.deepEqual(r.orders.map((o) => o.pieces), [["1001-A-2", "1001-A-10", "1001-B-1"], ["1002-A-1"]]);
    assert.deepEqual(r.orders.map((o) => o.key), ["rivasylt-it#1001:A+B|", "rivasylt-it#1002:A|"]);
    assert.deepEqual(r.out, []);
  });
  it("não leva o que já tem rastreio, já saiu, foi cancelado ou reembolsado; as outras peças da encomenda seguem", () => {
    const r = plan(
      part("1001-A-1"),
      part("1001-B-1", { status: "Cancelled", paid: false }),
      part("1001-C-1", { status: "Refund", refunded: "5" }),
      part("1001-D-1", TRACK),
      part("1001-E-1", { status: "In transit" }),
      part("1002-A-1", TRACK),
      part("1003-A-1", { status: "Cancelled", paid: false }),
      part("1004-A-1", { status: "Waiting for tracking update" }),
      part("1005-A-1", { status: "Resend" }),
      part("1006-A-1", { status: "Resend", tracking: "4PX0000000001CN" }),
    );
    assert.deepEqual(r.orders.flatMap((o) => o.pieces), ["1001-A-1", "1004-A-1", "1005-A-1"]);
    assert.deepEqual(r.out, []);
  });
  it("a proteção de envio não conta: a peça paga segue e a proteção não se pede à Mia", () => {
    const protection = (n: string) => part(n, { item: "Protezione Spedizione", paid: false, quote: "0", status: "Not quoted" });
    const r = plan(protection("1001-A-1"), part("1001-B-1"), protection("1002-A-1"), part("1002-B-1", { paid: false }), protection("1003-A-1"), part("1003-B-1", TRACK));
    assert.deepEqual(r.orders.map((o) => [o.key, o.pieces]), [["rivasylt-it#1001:B|", ["1001-B-1"]]]);
    assert.deepEqual(r.out, ["#1002: a peça 1002-B-1 está por pagar."]);
  });
  it("uma peça por pagar, por cotar ou presa deixa a encomenda toda de fora, com o motivo", () => {
    const cases: [Part, RegExp][] = [
      [part("1001-B-1", { paid: false }), /#1001: a peça 1001-B-1 está por pagar/],
      [part("1001-B-1", { paid: false, quote: "0", status: "Not quoted" }), /1001-B-1 está por cotar/],
      [part("1001-B-1", { status: "On hold" }), /On hold/],
      [part("1001-B-1", { status: "Address error" }), /Address error/],
      [part("1001-B-1", { status: "Something new" }), /Something new/],
      [part("1001-B-1", { refunded: "5" }), /estorno/],
      [part("1001-estranha"), /inesperado/],
    ];
    for (const [other, why] of cases) {
      const r = plan(part("1001-A-1"), other, part("1002-A-1"));
      assert.deepEqual(r.orders.map((o) => o.number), ["1002"], String(why));
      assert.equal(r.out.length, 1);
      assert.match(r.out[0], why);
    }
  });
});

describe("texto e dia", () => {
  it("é o formato aprovado a 24/12/2026", () => {
    const m = dailyListMessage("rivasylt-it", "RivaSylt IT", ["1001-A-1", "1001-B-1"]);
    assert.equal(m.text, `${HEAD}\n\n1001-A-1\n1001-B-1`);
    assert.match(m.textPt, /^Aqui está a lista de hoje\. .*\n\n1001-A-1\n1001-B-1$/s);
  });
  it("nas outras lojas diz a loja", () => {
    assert.match(dailyListMessage("essenza-vera", "Essenza Vera", ["1001-A-1"]).text, /^Here is today's list for Essenza Vera\. /);
  });
  it("o dia é o da China, até às 11:30 de lá", () => {
    assert.equal(listDay(new Date("2026-12-23T18:40:00Z")), "2026-12-24");
    assert.equal(listDay(new Date("2026-12-24T03:29:00Z")), "2026-12-24");
    assert.equal(listDay(new Date("2026-12-24T03:30:00Z")), "2026-12-25");
    assert.equal(listDay(new Date("2026-12-31T10:00:00Z")), "2027-01-01");
  });
});

describe("o que já está no grupo", () => {
  it("reconhece o mesmo pedido, encomenda a encomenda", () => {
    assert.equal(alreadyAsked(`${HEAD}\n\n1001-A-1\n1002-A-1`, "1002", true), true);
    assert.equal(alreadyAsked(`${HEAD}\n\n1001-A-1`, "100", true), false);
    assert.equal(alreadyAsked("1. #1001: any news?\n2. #1002: please ship both parts together", "1001", true), false);
    assert.equal(alreadyAsked("Please hold 1001-A and ship all together once 1001-B is paid", "1001", true), false);
    assert.equal(alreadyAsked("Please hold 1001-A and ship all together once 1001-B is paid", "1001", false), true);
  });
  it("reconhece um pedido para não enviar", () => {
    assert.equal(askedNotToShip("#1001: please do not ship it", "1001"), true);
    assert.equal(askedNotToShip("Please cancel #1001", "1001"), true);
    assert.equal(askedNotToShip("1. #1001: any news?\n2. Please cancel #1002", "1001"), false);
  });
});

describe("a mesma lista duas vezes no mesmo dia", () => {
  it("só as linhas com uma peça e mais nada contam como lista", () => {
    assert.deepEqual(listedPieces(`${HEAD}\n\n1001-A-1\n#1002-B-2 \n1003-A-1: wrong colour\n#1004, #1005`), ["1001-A-1", "1002-B-2"]);
    assert.deepEqual(listedPieces("- 1001-A-1\n2. 1001-B-1\n1002-A-1, 1002-A-2\n• 1003-A-1\n– 1004-A-1."), ["1001-A-1", "1001-B-1", "1002-A-1", "1002-A-2", "1003-A-1", "1004-A-1"]);
  });
  it("conta o dia da China, com a mesma hora limite", () => {
    const group = [{ at: new Date("2026-12-24T01:40:00Z"), text: "1001-A-1\n1002-A-1" }];
    assert.deepEqual(listedToday(group, ["1001-A-1", "1003-A-1"], new Date("2026-12-24T03:00:00Z")), ["1001-A-1"]);
    assert.deepEqual(listedToday(group, ["1001-A-1"], new Date("2026-12-24T18:00:00Z")), []);
  });
  it("uma mensagem sobre uma peça não trava a lista inteira", () => {
    const group = [{ at: new Date("2026-12-24T01:40:00Z"), text: "This one is broken:\n1001-A-1" }];
    assert.deepEqual(listedToday(group, ["1001-A-1", "1002-A-1", "1003-A-1"], new Date("2026-12-24T03:00:00Z")), []);
  });
});

describe("conferência com o grupo acabado de ler", () => {
  const now = new Date("2026-12-23T18:40:00Z");
  const list = (numbers: string[]) => `${HEAD}\n\n${numbers.map((n) => `${n}-A-1\n${n}-B-1`).join("\n")}`;
  const row = (numbers: string[], over = {}) => ({
    kind: "lista_diaria",
    orderKeys: numbers.map((n) => `rivasylt-it#${n}:A+B|`),
    ref: listRef("2026-12-24", "rivasylt-it"),
    approvedHow: "politica",
    text: list(numbers),
    ...over,
  });
  const said = (text: string, at = "2026-12-23T18:38:00Z") => [{ at: new Date(at), text }];
  const run = (r: ReturnType<typeof row>, g: { at: Date; text: string }[], when = now) => checkBeforeSend(r, g, when, () => "RivaSylt IT");

  it("a lista escrita à mão dois minutos antes não se repete, mesmo com o sim dele", () => {
    assert.equal(run(row(["1001", "1002"]), said(list(["1001", "1002"]))).do, "cancelar");
    assert.equal(run(row(["1001"], { approvedHow: "conversa" }), said(list(["1001", "1002"]))).do, "cancelar");
  });
  it("se só parte já lá está, pede o sim; com o sim dele segue inteira", () => {
    const g = said(list(["1002"]));
    assert.equal(run(row(["1001", "1002"]), g).do, "pedir_sim");
    assert.equal(run(row(["1001", "1002"], { approvedHow: "emanuel" }), g).do, "enviar");
  });
  it("falar de uma encomenda no grupo não a tira da lista", () => {
    assert.equal(run(row(["1001", "1002"]), said("Please ship both parts of #1001 together")).do, "enviar");
    assert.equal(run(row(["1001"]), said("1001-A-1: any news?")).do, "enviar");
  });
  it("a que se pediu para não enviar sai da lista", () => {
    const r = run(row(["1001", "1002"]), said("#1002: please do not ship it"));
    assert.ok(r.do === "encurtar");
    assert.equal(r.text, list(["1001"]));
    assert.deepEqual(r.keys, ["rivasylt-it#1001:A+B|"]);
    assert.equal(run(row(["1002"]), said("#1002: please do not ship it")).do, "pedir_sim");
  });
  it("sem nada no grupo segue; a lista da véspera não conta", () => {
    assert.equal(run(row(["1001"]), []).do, "enviar");
    assert.equal(run(row(["1001"]), said(list(["1001"]), "2026-12-23T01:40:00Z")).do, "enviar");
  });
  it("passada a hora limite pede o sim; com o sim dele segue", () => {
    const late = new Date("2026-12-24T04:00:00Z");
    assert.equal(run(row(["1001"]), [], late).do, "pedir_sim");
    assert.equal(run(row(["1001"], { approvedHow: "emanuel" }), [], late).do, "enviar");
  });
  it("o pedido de juntar partes também se confere", () => {
    const g = said("Please ship both parts of #1001 together");
    assert.equal(run(row(["1001"], { kind: "envio_junto", ref: "" }), g).do, "cancelar");
    assert.equal(run(row(["1001", "1002"], { kind: "envio_junto", ref: "" }), g).do, "pedir_sim");
    assert.equal(run(row(["1002"], { kind: "envio_junto", ref: "" }), g).do, "enviar");
  });
  it("sem conseguir ler as encomendas do pedido, pede o sim", () => {
    assert.equal(run(row([], { orderKeys: ["estranha"] }), []).do, "pedir_sim");
    assert.equal(run(row([]), []).do, "pedir_sim");
    assert.equal(run(row(["1001"], { text: "sem peças" }), []).do, "pedir_sim");
  });
});

describe("a lista de cada noite", () => {
  const night = new Date("2026-12-25T03:00:00Z");
  it("começa a 25/12 e só corre antes da hora limite", () => {
    assert.equal(nightlyStarted(new Date("2026-12-24T03:00:00Z")), false);
    assert.equal(nightlyStarted(night), true);
    assert.equal(pastCutoff(night), false);
    assert.equal(pastCutoff(new Date("2026-12-25T03:30:00Z")), true);
    assert.equal(pastCutoff(new Date("2026-12-25T15:59:00Z")), true);
    assert.equal(pastCutoff(new Date("2026-12-25T16:00:00Z")), false);
  });
  it("só avisa a equipa quando falta fazer alguma coisa, com a hora de Lisboa", () => {
    for (const state of ["pedida", "ja_havia", "vazia", "repetida"] as const) assert.equal(nightlyAlert({ state, message: "" }, night), "");
    assert.match(nightlyAlert({ state: "leitura", message: "" }, night), /não saiu.*até às 03:30/);
    assert.match(nightlyAlert({ state: "leitura", message: "" }, new Date("2027-07-01T03:00:00Z")), /até às 04:30/);
    assert.match(nightlyAlert({ state: "repetida", message: "", missing: ["1001-A-1"] }, night), /Faltam nela.*\n1001-A-1\n/s);
    assert.match(nightlyAlert({ state: "vazia", message: "", out: ["#1001: a peça 1001-A-1 está por pagar."] }, night), /#1001: a peça/);
    assert.match(nightlyAlert({ state: "recusada", message: "Sem grupo" }, night), /Sem grupo/);
  });
});

describe("saída sem aprovação", () => {
  const base = { policy: "tudo_com_sim", category: "operacional" as const, autoApprovedToday: AUTO_SEND_DAILY_CAP, firstInChat: false };
  it("a da RivaSylt sai sem o sim e fora do limite de 3 por dia; a primeira mensagem no grupo não", () => {
    assert.equal(canAutoApprove({ ...base, dailyList: "rivasylt-it" }).ok, true);
    assert.equal(canAutoApprove({ ...base, dailyList: "rivasylt-it", firstInChat: true }).ok, false);
    assert.equal(canAutoApprove(base).ok, false);
  });
  it("a das outras lojas fica por aprovar, seja qual for a política", () => {
    for (const store of ["essenza-vera", "?"])
      assert.equal(canAutoApprove({ ...base, policy: "sensiveis_com_sim", autoApprovedToday: 0, dailyList: store }).ok, false);
  });
  it("não pede confirmação de custo nem entra na mensagem única", () => {
    const { text, textPt } = dailyListMessage("rivasylt-it", "RivaSylt IT", ["1001-A-1"]);
    assert.equal(miaApprovalBlocker({ kind: "lista_diaria", text, textPt }, {}), null);
    assert.equal(isJoinable({ status: "por_aprovar", kind: "lista_diaria", text, textPt, cost: null }), false);
  });
});
