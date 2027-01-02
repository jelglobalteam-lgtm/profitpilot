import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { isLabelAsk, labelListText } from "../src/lib/mia-label-list.ts";
import { citedOrders } from "../src/lib/mia-review-core.ts";
import { toPart, type Part } from "../src/lib/primeflow/core.ts";
import { LABEL_WAIT, askState, labelAsks, labelParcels, labelReport, pfDate, productTimes, type PastAsk } from "../src/lib/primeflow/label-wait.ts";

const NOW = new Date("2026-06-20T09:00:00Z");
const DAY = 86_400_000;
/** Uma data n dias antes de NOW, como a PrimeFlow a escreve. */
const ago = (n: number) => new Date(NOW.getTime() - n * DAY).toISOString().slice(0, 19).replace("T", " ");
let id = 0;
type Over = { number?: string; item?: string; tracking?: string; status?: string; paid?: number; left?: number | null; label?: number | null; created?: number; unpaid?: boolean; refunded?: number; store?: string };
function part(o: Over): Part {
  const paid = o.paid ?? 10;
  return toPart({
    id: ++id,
    status: o.status ?? (o.left === undefined || o.left === null ? "Waiting for tracking update" : "In transit"),
    order_payment_status: o.unpaid ? "0" : "1",
    store: { name: o.store ?? "loja" },
    created_date: ago(o.created ?? paid),
    payment_date: ago(paid),
    in_transit_date: typeof o.left === "number" ? ago(o.left) : null,
    last_shipping_update: "Parcel information received",
    last_logistics_update_date: o.label === null ? "" : ago(o.label ?? paid - 1),
    tracking: { airway_bill_number: o.tracking ?? `TEST${String(id).padStart(10, "0")}CN` },
    line_item: { app_order_detail_number: o.number ?? "1001-A-1", product_title: o.item ?? "Camisola", product_variant_title: "Azul / M", quote_price: "10", refunded_amount: String(o.refunded ?? 0) },
  });
}
/** Envios de um produto, cada um de uma loja para o mesmo número não parecer um reenvio: dias do pagamento ao primeiro movimento, do mais recente para o mais antigo. */
const history = (item: string, days: number[]) => days.map((d, i) => part({ item, store: `loja${i}`, paid: 1 + i + d, left: 1 + i }));
const one = (open: Over, past: Part[] = []) => labelParcels([part(open)], productTimes(past), NOW).parcels[0];
const daysLate = (p: { dueAt: Date }) => (NOW.getTime() - p.dueAt.getTime()) / DAY;

describe("tempo normal de cada produto", () => {
  it("é a mediana, e um envio preso não a estraga", () => {
    const t = productTimes(history("Camisola", [6, 9, 8, 30, 10])).get("camisola");
    assert.deepEqual([t?.shipments, Math.round(t!.days)], [5, 9]);
  });
  it("só contam os mais recentes: acompanha um produto que passou a demorar mais", () => {
    const t = productTimes(history("Camisola", [...Array(LABEL_WAIT.recentShipments).fill(9), ...Array(20).fill(3)])).get("camisola");
    assert.deepEqual([t?.shipments, Math.round(t!.days)], [LABEL_WAIT.recentShipments, 9]);
  });
  it("as variantes juntam-se e o mesmo pacote conta uma vez", () => {
    const same = [1, 2].map((n) => part({ number: `1002-A-${n}`, tracking: "TESTSAME000001", paid: 8, left: 2 }));
    assert.equal(productTimes(same).get("camisola")?.shipments, 1);
  });
  it("de fora: pacotes com vários produtos, mesmo de encomendas diferentes, reenvios, cancelados, reembolsados e por pagar", () => {
    const mixed = [part({ number: "1001-A-1", item: "Calças", tracking: "TESTMIX0000001", paid: 12, left: 2 }), part({ number: "1002-A-1", item: "Casaco", tracking: "TESTMIX0000001", paid: 12, left: 2 })];
    const rest = [
      part({ number: "1003-A-1", item: "Calças", status: "Resend", left: 2 }),
      part({ number: "1004-A-1", item: "Calças", status: "Cancelled", left: 2 }),
      part({ number: "1005-A-1", item: "Calças", refunded: 10, left: 2 }),
      part({ number: "1006-A-1", item: "Calças", unpaid: true, left: 2 }),
    ];
    assert.equal(productTimes([...mixed, ...rest]).size, 0);
  });
});

describe("quando se pergunta", () => {
  it("o que demora mais espera mais: mesma data, calças atrasadas e camisola a tempo", () => {
    const past = [...history("Calças", [5, 5, 5, 5, 5]), ...history("Camisola", [9, 9, 9, 9, 9])];
    assert.equal(one({ item: "Calças", paid: 8 }, past).late, true);
    assert.equal(one({ item: "Camisola", paid: 8 }, past).late, false);
    assert.ok(Math.abs(daysLate(one({ item: "Calças", paid: 8 }, past)) - 1) < 0.01);
  });
  it("com menos de 5 envios vale o 8.º dia desde a etiqueta", () => {
    const past = history("Camisola", [3, 3, 3, 3]);
    assert.equal(one({ paid: 9, label: 7.9 }, past).late, false);
    assert.equal(one({ paid: 9, label: 8 }, past).late, true);
  });
  it("ao 14.º dia desde a etiqueta pergunta-se sempre", () => {
    const past = history("Camisola", [25, 25, 25, 25, 25]);
    assert.equal(one({ paid: 15, label: 13.9 }, past).late, false);
    assert.match(one({ paid: 15, label: 14 }, past).why, /limite para todos/);
    assert.equal(one({ paid: 15, label: 14 }, past).late, true);
  });
  it("num pacote com vários produtos manda o mais lento", () => {
    const past = [...history("Calças", [4, 4, 4, 4, 4]), ...history("Camisola", [9, 9, 9, 9, 9])];
    const both = ["Calças", "Camisola"].map((item, n) => part({ number: `1001-${"AB"[n]}-1`, item, tracking: "TESTMIX0000002", paid: 8 }));
    const [p] = labelParcels(both, productTimes(past), NOW).parcels;
    assert.equal(p.late, false);
    assert.match(p.why, /Camisola/);
  });
  it("o tempo parado do nosso lado antes da etiqueta não conta", () => {
    const past = history("Camisola", [5, 5, 5, 5, 5]);
    // Pago há 20 dias, mas a etiqueta só saiu há 1 (morada por corrigir).
    assert.equal(one({ paid: 20, label: 1 }, past).late, false);
  });
  it("num reenvio conta a peça nova, e não o pagamento antigo", () => {
    assert.equal(one({ paid: 30, created: 3, label: 2 }, history("Camisola", [5, 5, 5, 5, 5])).late, false);
  });
  it("o que já andou não entra, e sem data da etiqueta fica à parte", () => {
    const r = labelParcels([part({ left: 1 }), part({ label: null })], new Map(), NOW);
    assert.deepEqual([r.parcels.length, r.undated.length], [0, 1]);
  });
  it("datas da PrimeFlow", () => {
    assert.equal(pfDate("20-06-2026 04:27 : Parcel information received · 2026-06-20 03:27:34")?.toISOString(), "2026-06-20T03:27:34.000Z");
    assert.equal(pfDate("sem data"), null);
  });
});

const past = (o: Partial<PastAsk>): PastAsk => ({ id: "p1", status: "respondida", textEn: "Order #1001-A (RivaSylt IT), tracking TEST1234567CN. Only label information since 10/06. Has the parcel left the warehouse? If not, when will it ship?", followUp: "", notes: [], updatedAt: new Date("2026-06-15T09:00:00Z"), ...o });
const state = (...asks: PastAsk[]) => askState("1001", "TEST1234567CN", asks, NOW);

describe("o que já se perguntou", () => {
  it("um prazo dado espera até esse dia e depois repõe-se o mesmo pedido", () => {
    assert.deepEqual(state(past({ notes: ["VOLTA A 21/06/2026: a Mia disse 2 a 4 dias."] })), { kind: "espera", id: "p1", until: "2026-06-21" });
    assert.equal(state(past({ notes: ["VOLTA A 20/06/2026: x"] })).kind, "repor");
    assert.equal(state(past({ notes: ["", "Retirado sem ser enviado: VOLTA A 22/06: x"] })).kind, "espera");
  });
  it("sem ano, em dezembro, janeiro é o do ano seguinte", () => {
    const r = askState("1001", "TEST1234567CN", [past({ notes: ["VOLTA A 03/01: x"], updatedAt: new Date("2026-12-30T09:00:00Z") })], new Date("2026-12-31T09:00:00Z"));
    assert.deepEqual(r, { kind: "espera", id: "p1", until: "2027-01-03" });
  });
  it("por enviar, enviada e respondida sem data", () => {
    assert.deepEqual(state(past({ status: "rascunho" })), { kind: "pedida", id: "p1", sent: false });
    assert.deepEqual(state(past({ status: "enviada" }), past({ id: "p2", updatedAt: NOW })), { kind: "pedida", id: "p1", sent: true });
    assert.equal(state(past({ notes: ["They are on their way."] })).kind, "respondida");
  });
  it("outro assunto, outra encomenda ou outro rastreio não contam", () => {
    assert.equal(state(past({ textEn: "Order #1001 (RivaSylt IT). Please change the address." })).kind, "nova");
    assert.equal(askState("1002", "TEST1234567CN", [past({})], NOW).kind, "nova");
    assert.equal(askState("1001", "TEST7654321CN", [past({})], NOW).kind, "nova");
  });
});

describe("a lista da rotina", () => {
  const store = (p: Part) => (p.store.startsWith("loja") ? "RivaSylt IT" : null);
  it("diz o que perguntar, com o texto pronto, e o que esperar", () => {
    const parts = [...history("Calças", [5, 5, 5, 5, 5]), part({ number: "1007-A-1", item: "Calças", tracking: "TESTLATE00001", paid: 9 }), part({ number: "1008-A-1", item: "Calças", tracking: "TESTSOON00001", paid: 3 })];
    const r = labelReport({ parts, complete: true }, [], store, NOW);
    assert.match(r, /PERGUNTAR AGORA[^\n]*: 1\n- #1007 [\s\S]*textEn: Order #1007-A \(RivaSylt IT\), tracking TESTLATE00001\./);
    assert.match(r, /ESPERAR, não perguntar: 1\n- #1008 /);
    assert.match(r, /- Calças: 5,0 dias \(5 envios\)/);
    assert.doesNotMatch(r, /ATENÇÃO/);
    assert.match(labelReport({ parts, complete: false }, [], store, NOW), /^ATENÇÃO/);
  });
  it("um rascunho feito cedo de mais é assinalado", () => {
    const parts = [...history("Calças", [5, 5, 5, 5, 5]), part({ number: "1001-A-1", item: "Calças", tracking: "TEST1234567CN", paid: 3 })];
    assert.match(labelReport({ parts, complete: true }, [past({ status: "rascunho" })], store, NOW), /CEDO DE MAIS[^\n]*: 1\n- #1001/);
  });
  it("lojas que já não se seguem ficam de fora", () => {
    assert.match(labelReport({ parts: [part({ paid: 20 })], complete: true }, [], () => null, NOW), /PERGUNTAR AGORA[^\n]*: 0/);
  });
});

describe("uma só pergunta com a lista", () => {
  const asks = ["A", "B"].map((l, n) => part({ number: `1001-${l}-1`, tracking: "TESTDUO000001", paid: 20 + n })).concat(part({ number: "1002-A-1", paid: 20 }));
  const texts = labelParcels(asks, new Map(), NOW).parcels.flatMap((p) => labelAsks(p, () => "RivaSylt IT")).map((a) => ({ en: a.textEn, pt: a.textPt }));
  it("reconhece o texto da rotina e mais nenhum", () => {
    assert.equal(texts.length, 2);
    assert.ok(texts.every(isLabelAsk));
    assert.equal(isLabelAsk({ ...texts[0], en: `${texts[0].en} Urgent.` }), false);
    assert.equal(isLabelAsk({ en: texts[0].en, pt: texts[1].pt }), false);
  });
  it("cada encomenda continua a ligar-se à loja e às letras", () => {
    assert.deepEqual(citedOrders(labelListText(texts, "en")).sort((a, b) => a.order.localeCompare(b.order)), [
      { store: "rivasylt-it", order: "1001", parts: ["A", "B"] },
      { store: "rivasylt-it", order: "1002", parts: ["A"] },
    ]);
  });
});
