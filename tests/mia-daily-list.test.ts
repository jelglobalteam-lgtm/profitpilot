import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { alreadyAsked, askedNotToShip, checkBeforeSend, dailyListMessage, listDay, listRef, planDailyOrder } from "@/lib/mia-daily-list";
import { miaApprovalBlocker } from "@/lib/cost-guard-core";
import { isJoinable } from "@/lib/mia-joint-message";
import { AUTO_SEND_DAILY_CAP, canAutoApprove } from "@/lib/whatsapp-outbox-core";
import { toPart, type Part } from "@/lib/primeflow/core";

// Dados inventados, com a forma dos reais.
const part = (number: string, over: { status?: string; paid?: boolean; tracking?: string; refunded?: string; shipped?: string } = {}): Part =>
  toPart({
    status: over.status ?? "Processing",
    order_payment_status: over.paid === false ? "0" : "1",
    in_transit_date: over.shipped ?? "",
    line_item: { app_order_detail_number: number, quantity: "1", quote_price: "10", refunded_amount: over.refunded ?? "0" },
    tracking: { airway_bill_number: over.tracking ?? "" },
  });
const plan = (parts: Part[], complete = true) => planDailyOrder({ store: "rivasylt-it", number: "1001", complete }, parts);
const HEAD = "Orders for 24/12 (RivaSylt IT). All parts are paid, please ship each order together:";

describe("que encomendas entram na lista", () => {
  it("duas partes pagas, de letras diferentes ou da mesma letra; a cancelada não conta", () => {
    const two = plan([part("1001-A-1"), part("1001-B-1"), part("1001-C-1", { status: "Cancelled", paid: false })]);
    assert.ok(two.ok);
    assert.equal(two.order.key, "rivasylt-it#1001:A+B|");
    const same = plan([part("1001-A-1"), part("1001-A-2", { status: "Waiting for tracking update", tracking: "4PX0000000001CN" })]);
    assert.ok(same.ok);
    assert.equal(same.order.key, "rivasylt-it#1001:A|");
  });
  it("fica de fora o que não cumpre, com o motivo", () => {
    const a = part("1001-A-1", { tracking: "4PX0000000001CN" });
    const no: [string, Part[], RegExp][] = [
      ["uma só parte", [a], /duas partes/],
      ["a outra cancelada", [a, part("1001-B-1", { status: "Cancelled" })], /duas partes/],
      ["uma por pagar", [a, part("1001-B-1", { paid: false })], /1001-B-1 está por pagar/],
      ["uma já saiu", [a, part("1001-B-1", { shipped: "2026-12-20" })], /já saiu/],
      ["em trânsito", [a, part("1001-B-1", { status: "In transit" })], /In transit/],
      ["em espera", [a, part("1001-B-1", { status: "On hold" })], /On hold/],
      ["erro de morada", [a, part("1001-B-1", { status: "Address error" })], /Address error/],
      ["estado desconhecido", [a, part("1001-B-1", { status: "Something new" })], /Something new/],
      ["com estorno", [a, part("1001-B-1", { refunded: "5" })], /estorno/],
      ["mesmo rastreio", [a, part("1001-B-1", { tracking: "4PX0000000001CN" })], /mesmo rastreio/],
      ["de outra encomenda", [a, part("1002-B-1")], /inesperado/],
      ["não está na PrimeFlow", [], /duas partes/],
    ];
    for (const [name, parts, why] of no) {
      const r = plan(parts);
      assert.ok(!r.ok, name);
      assert.match(r.why, why, name);
    }
    assert.equal(plan([a, part("1001-B-1")], false).ok, false, "lista incompleta");
  });
});

describe("texto e dia", () => {
  it("é o formato que o Emanuel autorizou", () => {
    assert.equal(dailyListMessage("2026-12-24", "RivaSylt IT", ["1001", "1002"]).text, `${HEAD}\n#1001, #1002`);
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
    assert.equal(alreadyAsked(`${HEAD}\n#1001, #1002`, "1002", true), true);
    assert.equal(alreadyAsked(`${HEAD}\n#11001`, "1001", true), false);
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

describe("conferência com o grupo acabado de ler", () => {
  const now = new Date("2026-12-23T18:40:00Z");
  const row = (numbers: string[], over = {}) => ({
    kind: "lista_diaria",
    orderKeys: numbers.map((n) => `rivasylt-it#${n}:A+B|`),
    ref: listRef("2026-12-24", "rivasylt-it"),
    approvedHow: "politica",
    ...over,
  });
  const said = (text: string, at = "2026-12-23T18:38:00Z") => [{ at: new Date(at), text }];
  const run = (r: ReturnType<typeof row>, g: { at: Date; text: string }[], when = now) => checkBeforeSend(r, g, when, () => "RivaSylt IT");

  it("a lista escrita à mão dois minutos antes não se repete", () => {
    const r = run(row(["1001", "1002"]), said(`${HEAD}\n#1001, #1002`));
    assert.equal(r.do, "cancelar");
  });
  it("se só parte já lá está, seguem as outras", () => {
    const r = run(row(["1001", "1002", "1003"]), said(`${HEAD}\n#1002`));
    assert.ok(r.do === "encurtar");
    assert.equal(r.text, `${HEAD}\n#1001, #1003`);
    assert.deepEqual(r.keys, ["rivasylt-it#1001:A+B|", "rivasylt-it#1003:A+B|"]);
  });
  it("a que se pediu para não enviar sai da lista", () => {
    const r = run(row(["1001", "1002"]), said("#1002: please do not ship it"));
    assert.ok(r.do === "encurtar");
    assert.equal(r.text, `${HEAD}\n#1001`);
    assert.equal(run(row(["1002"]), said("#1002: please do not ship it")).do, "pedir_sim");
  });
  it("sem nada no grupo segue; uma mensagem antiga ou de outra encomenda não conta", () => {
    assert.equal(run(row(["1001"]), []).do, "enviar");
    assert.equal(run(row(["1001"]), said(`${HEAD}\n#1001`, "2026-12-10T10:00:00Z")).do, "enviar");
    assert.equal(run(row(["1001"]), said(`${HEAD}\n#1009`)).do, "enviar");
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
  });
});

describe("saída sem aprovação", () => {
  const base = { policy: "tudo_com_sim", category: "operacional" as const, autoApprovedToday: AUTO_SEND_DAILY_CAP, firstInChat: false };
  it("sai sem o sim e fora do limite de 3 por dia; a primeira mensagem no grupo não", () => {
    assert.equal(canAutoApprove({ ...base, dailyList: true }).ok, true);
    assert.equal(canAutoApprove({ ...base, dailyList: true, firstInChat: true }).ok, false);
    assert.equal(canAutoApprove(base).ok, false);
  });
  it("não pede confirmação de custo nem entra na mensagem única", () => {
    const { text, textPt } = dailyListMessage("2026-12-24", "RivaSylt IT", ["1001"]);
    assert.equal(miaApprovalBlocker({ kind: "lista_diaria", text, textPt }, {}), null);
    assert.equal(isJoinable({ status: "por_aprovar", kind: "lista_diaria", text, textPt, cost: null }), false);
  });
});
