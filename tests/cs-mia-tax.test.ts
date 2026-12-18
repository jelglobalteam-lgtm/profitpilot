import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildMiaTaxReport, evalBalance, parseMiaTaxInvoices, parseOrderList } from "@/lib/cs-mia-tax";

const at = (d: string) => new Date(`${d}T08:00:00Z`);
const inv = (d: string, n: string, amount: number, list: string) => ({
  at: at(d),
  text: `<documento omitido>\nTotal Amount:€ ${amount}\nInvoice Number:${n}-TPB\nupdated\nOrder :\n${list}`,
});
const STORES = [
  { key: "it", name: "Itália", euTax: true },
  { key: "uk", name: "Reino Unido", euTax: false },
];
const order = (store: string, number: number, d: string, shipped = true) => ({ store, number, date: at(d), shipped });

describe("leitura das faturas na conversa da Mia", () => {
  it("conta encomendas e não pacotes", () => {
    assert.deepEqual(parseOrderList("1104-A-1\n1105-A-1\n1105-B-1\n#1106-A"), [1104, 1105, 1106]);
  });

  it("mesmo número com outro valor é outra fatura; mensagem repetida não", () => {
    const r = parseMiaTaxInvoices([
      inv("2026-11-25", "WWLLY20261125A01", 35, "1236-A-1"),
      inv("2026-11-25", "WWLLY20261125A01", 35, "1236-A-1"),
      inv("2026-11-27", "WWLLY20261125A01", 130, "1309-C"),
    ]);
    assert.deepEqual(r.map((i) => i.amount), [35, 130]);
  });

  it("refaz as contas do saldo", () => {
    assert.equal(evalBalance("100.1*2+10.05-35-20-15"), 140.25);
    assert.equal(evalBalance("€91.13-€70.16"), 20.97);
    assert.equal(evalBalance("texto"), null);
  });
});

describe("buildMiaTaxReport", () => {
  it("apanha a encomenda cobrada outra vez quando sai em partes", () => {
    const r = buildMiaTaxReport({
      stores: STORES,
      orders: [order("it", 1216, "2026-11-18"), order("it", 1217, "2026-11-18"), order("it", 1218, "2026-11-18")],
      lines: [
        inv("2026-11-20", "WWLLY20261120A01", 10, "1216-B-1\n1217-A-1"),
        inv("2026-11-21", "WWLLY20261121A01", 10, "1216-A-1\n1218-A-1"),
      ],
    });
    assert.equal(r.extraTotal, 5);
    assert.deepEqual(r.invoices[0].repeated, [1216]);
    assert.equal(r.total, 20);
  });

  it("não conta como cobrança a mais quando a Mia já descontou", () => {
    const r = buildMiaTaxReport({
      stores: STORES,
      orders: [order("it", 1216, "2026-11-18"), order("it", 1218, "2026-11-18")],
      lines: [
        inv("2026-11-20", "WWLLY20261120A01", 5, "1216-B-1"),
        inv("2026-11-21", "WWLLY20261121A01", 5, "1216-A-1\n1218-A-1"),
      ],
    });
    assert.equal(r.extraTotal, 0);
  });

  it("separa as lojas pelo número e pela data; 0 € é a loja sem taxa UE", () => {
    const orders = [order("it", 1007, "2026-12-06"), order("uk", 1007, "2026-12-09")];
    const r = buildMiaTaxReport({
      stores: STORES,
      orders,
      lines: [
        inv("2026-12-09", "WWLLY20261209A02", 5, "1007-A-1"),
        inv("2026-12-12", "WWLLY20261212A02", 0, "1007-A-1"),
      ],
    });
    assert.deepEqual(r.invoices.map((i) => i.store), ["uk", "it"]);
    assert.equal(r.extraTotal, 0);
  });

  it("avisa da fatura sem lista e das encomendas sem fatura, e lê o último saldo", () => {
    const r = buildMiaTaxReport({
      stores: STORES,
      orders: [1300, 1301, 1302].map((n) => order("it", n, "2026-11-25")),
      lines: [
        inv("2026-11-28", "WWLLY20261128A01", 5, "1300-A-1"),
        inv("2026-12-02", "WWLLY20261202A01", 5, ""),
        inv("2026-12-03", "WWLLY20261203A01", 5, "1302-A-1"),
        { at: at("2026-12-04"), text: "All left ：100.5-150-5= €-54.50" },
      ],
    });
    assert.deepEqual(r.withoutList.map((i) => i.number), ["WWLLY20261202A01"]);
    assert.deepEqual(r.unlisted, [{ store: "it", number: 1301 }]);
    assert.equal(r.unlistedCapacity, 1);
    assert.equal(r.balance?.value, -54.5);
    assert.equal(r.balanceErrors.length, 0);
  });
});
