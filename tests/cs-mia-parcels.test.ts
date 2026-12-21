import { test } from "node:test";
import assert from "node:assert/strict";
import { carrierOf, extraTax, sameDaySplitIssues, splitParcels, splitStatus, taxPerPackage, type ParcelPart } from "@/lib/cs-mia-parcels";

const part = (number: string, tracking: string, paidOn: string, supplier = "F1", store = "loja-a"): ParcelPart => ({ number, store, tracking, supplier, paidOn });

test("carrierOf usa os 4 primeiros caracteres do rastreio", () => {
  assert.equal(carrierOf("4PX300000000001CN"), "4PX3");
  assert.equal(carrierOf("ABCDX0000001ZZ"), carrierOf("ABCDO0000002ZZ"));
  assert.notEqual(carrierOf("4PX300000000001CN"), carrierOf("ABCDX0000001ZZ"));
});

test("splitParcels: um pacote por encomenda não é taxa a dobrar", () => {
  const r = splitParcels([part("2001-A-1", "4PX1", "2026-01-05"), part("2001-A-2", "4PX1", "2026-01-05")], ["loja-a"]);
  assert.deepEqual(r, { orders: 1, packages: 1, split: [] });
});

test("splitParcels: partes pagas em dias diferentes, mesmo fornecedor e transportadora, são evitáveis", () => {
  const r = splitParcels([part("2002-A-1", "4PX10", "2026-01-06 10:00"), part("2002-B-1", "4PX11", "2026-01-05 09:00")], ["loja-a"]);
  assert.equal(r.packages, 2);
  assert.deepEqual(r.split, [{ order: "2002", store: "loja-a", packages: 2, avoidable: true, paidDays: ["2026-01-05", "2026-01-06"] }]);
});

test("splitParcels: transportadoras diferentes não são evitáveis; lojas fora do âmbito e partes sem rastreio ficam de fora", () => {
  const r = splitParcels(
    [
      part("2003-A-1", "4PX20", "2026-01-05"),
      part("2003-B-1", "YT20", "2026-01-05", "F2"),
      part("2004-A-1", "4PX30", "2026-01-05", "F1", "loja-b"),
      part("2004-B-1", "4PX31", "2026-01-05", "F1", "loja-b"),
      part("2005-A-1", "", "2026-01-05"),
    ],
    ["loja-a"],
  );
  assert.equal(r.orders, 1);
  assert.equal(r.split.length, 1);
  assert.equal(r.split[0].avoidable, false);
});

test("taxPerPackage e extraTax: uma taxa por cada pacote além do primeiro", () => {
  const per = taxPerPackage([
    { storeName: "loja-a", amount: 50, quantity: 10 },
    { storeName: "loja-a", amount: 25, quantity: 5 },
    { storeName: "loja-b", amount: 0, quantity: 4 },
    { storeName: "loja-c", amount: 9, quantity: null },
  ]);
  assert.deepEqual(per, { "loja-a": 5, "loja-b": 0 });
  const split = [
    { order: "1", store: "loja-a", packages: 3, avoidable: true, paidDays: [] },
    { order: "2", store: "loja-a", packages: 2, avoidable: false, paidDays: [] },
    { order: "3", store: "loja-b", packages: 2, avoidable: true, paidDays: [] },
  ];
  assert.equal(extraTax(split, per), 15);
  assert.equal(extraTax(split, per, true), 10);
});

test("sameDaySplitIssues: só partes pagas no mesmo dia, mesma transportadora e com imposto viram pedido à Mia", () => {
  const split = [
    { order: "3001", store: "loja-a", packages: 2, avoidable: true, paidDays: ["2026-01-05"] },
    { order: "3002", store: "loja-a", packages: 2, avoidable: true, paidDays: ["2026-01-05", "2026-01-06"] },
    { order: "3003", store: "loja-a", packages: 2, avoidable: false, paidDays: ["2026-01-05"] },
    { order: "3004", store: "loja-b", packages: 2, avoidable: true, paidDays: ["2026-01-05"] },
  ];
  const r = sameDaySplitIssues(split, { "loja-a": 5, "loja-b": 0 }, { "loja-a": "Loja A" });
  assert.equal(r.length, 1);
  assert.equal(r[0].order, "3001");
  assert.match(r[0].issue.message, /#3001 \(Loja A\).*05\/01.*2 pacotes, 5,00 €/);
  assert.match(r[0].issue.ask, /^Hi Mia, order #3001/);
  assert.equal(splitStatus({ ...split[1] }, null).state, "nao_se_reclama");
  assert.match(splitStatus({ ...split[2] }, null).text, /armazéns/);
});
