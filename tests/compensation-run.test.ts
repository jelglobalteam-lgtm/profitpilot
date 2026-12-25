import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  compBlocker,
  expectedAmount,
  runCompensation,
  splitRefund,
  type CompCase,
  type CompDeps,
  type CompOrder,
  type ShopResult,
} from "../src/lib/compensation-run-core.ts";

const NOW = new Date("2026-12-18T14:00:00Z");
type Comp = NonNullable<CompCase["compensation"]>;

function makeCase(k: Partial<Comp> = {}, over: Partial<CompCase> = {}): CompCase {
  return {
    id: "6afae9909d89065ede3b45e0",
    store: "rivasylt-it",
    orderNumber: "#1001",
    customerEmail: "Cliente@example.com",
    customerName: "Cliente",
    deletedAt: null,
    openedAt: new Date("2026-12-10T09:00:00Z"),
    compensation: {
      kind: "reembolso_parcial",
      percent: 10,
      amount: 8.24,
      status: "confirmada",
      confirmedAt: new Date("2026-12-18T09:00:00Z"),
      confirmedBy: "u1",
      attempts: 0,
      startedAt: null,
      sealOk: true,
      ...k,
    },
    ...over,
  };
}
// Valores da #1001: artigos 82,43, portes 3,45, total 85,88.
function makeOrder(over: Partial<CompOrder> = {}): CompOrder {
  return {
    id: "gid://shopify/Order/1",
    name: "#1001",
    email: "cliente@example.com",
    currency: "EUR",
    customerId: "gid://shopify/Customer/1",
    cancelled: false,
    fulfilled: false,
    openDispute: false,
    itemsPaid: 82.43,
    received: 85.88,
    refunded: 0,
    refunds: [],
    sales: [{ id: "t1", gateway: "shopify_payments", amount: 85.88, refunded: 0 }],
    ...over,
  };
}
function makeDeps(c: CompCase, o: CompOrder | null, result: ShopResult = { ok: true, id: "R1" }, credits: Array<{ id: string; amount: number }> = []) {
  const log = { calls: [] as string[], status: c.compensation!.status, error: "" };
  const go = (name: string) => async () => {
    log.calls.push(name);
    return result;
  };
  const deps: CompDeps = {
    loadCase: async () => ({ ...c, compensation: { ...c.compensation!, status: log.status } }),
    readOrder: async () => o,
    readCredits: async () => credits,
    reserve: async () => {
      if (log.status !== "confirmada") return false;
      log.status = "em_execucao";
      return true;
    },
    refund: go("refund"),
    credit: go("credit"),
    cancel: go("cancel"),
    finish: async (_c, status, info) => {
      log.status = status;
      log.error = info.error ?? "";
    },
  };
  return { deps, log };
}
const run = (d: CompDeps, confirm = true) => runCompensation(d, { caseId: "x", confirm, now: NOW });

describe("conta da compensação", () => {
  it("parcial e crédito sobre os artigos, sem portes; cancelamento com tudo o que foi pago", () => {
    const o = makeOrder();
    assert.equal(expectedAmount("reembolso_parcial", 10, o), 8.24);
    assert.equal(expectedAmount("credito", 50, o), 41.22);
    assert.equal(expectedAmount("cancelamento", 100, o), 85.88);
  });
  it("reparte por vários pagamentos e recusa se não chegar", () => {
    const sales = [
      { id: "a", gateway: "g", amount: 5, refunded: 1 },
      { id: "b", gateway: "g", amount: 10, refunded: 0 },
    ];
    assert.deepEqual(splitRefund(6, sales)!.map((p) => p.amount), [4, 2]);
    assert.equal(splitRefund(15, sales), null);
  });
});

describe("compBlocker", () => {
  const why = (k: Partial<Comp>, o: Partial<CompOrder>) => compBlocker(makeCase(k), makeOrder(o))?.why ?? null;
  it("aceita a conta certa e recusa as outras", () => {
    assert.equal(why({}, {}), null);
    assert.match(why({ amount: 8.59 }, {})!, /conta certa é 8,24/);
    assert.equal(why({ kind: "cancelamento", percent: 100, amount: 85.88 }, {}), null);
    assert.match(why({ kind: "cancelamento", percent: 100, amount: 82.43 }, {})!, /conta certa é 85,88/);
  });
  it("recusa disputa, reembolso anterior, encomenda de outro email e cancelar o que já foi expedido", () => {
    assert.match(why({}, { openDispute: true })!, /disputa/);
    assert.match(why({}, { refunded: 5 })!, /já tem/);
    assert.match(why({}, { email: "outro@example.com" })!, /mesmo cliente/);
    assert.match(why({ kind: "cancelamento", percent: 100, amount: 85.88 }, { fulfilled: true })!, /expedição/);
  });
});

describe("runCompensation", () => {
  it("só executa o que o Emanuel confirmou", async () => {
    for (const status of ["proposta", "executada", "falhada"]) {
      const { deps, log } = makeDeps(makeCase({ status }), makeOrder());
      assert.equal((await run(deps)).done, false);
      assert.deepEqual(log.calls, []);
    }
    const { deps, log } = makeDeps(makeCase({ confirmedBy: null }), makeOrder());
    assert.match((await run(deps)).message, /registo da confirmação/);
    assert.deepEqual(log.calls, []);
  });
  it("um valor mudado depois da confirmação, ou confirmado fora da app, não se executa", async () => {
    const { deps, log } = makeDeps(makeCase({ sealOk: false }), makeOrder());
    assert.match((await run(deps)).message, /não é o que o Emanuel confirmou/);
    assert.deepEqual([log.calls, log.status], [[], "confirmada"]);
  });
  it("sem confirm não executa; com confirm executa uma só vez", async () => {
    const { deps, log } = makeDeps(makeCase(), makeOrder());
    assert.equal((await run(deps, false)).preview, true);
    assert.deepEqual(log.calls, []);
    assert.equal((await run(deps)).done, true);
    assert.equal((await run(deps)).done, false);
    assert.deepEqual([log.calls, log.status], [["refund"], "executada"]);
  });
  it("valor errado fica falhada, com a conta certa escrita", async () => {
    const { deps, log } = makeDeps(makeCase({ amount: 8.89 }), makeOrder());
    await run(deps);
    assert.deepEqual([log.calls, log.status], [[], "falhada"]);
    assert.match(log.error, /8,24/);
  });
  it("recusa da Shopify fica logo falhada, com o motivo, e não se repete sozinha", async () => {
    const a = makeDeps(makeCase(), makeOrder(), { ok: false, certain: true, error: "recusado" });
    assert.match((await run(a.deps)).why!, /recusou \(recusado\)/);
    assert.equal(a.log.status, "falhada");
    assert.match(a.log.error, /recusado/);
    await run(a.deps);
    assert.deepEqual(a.log.calls, ["refund"]);
  });
  it("«ver se ficou feita» nunca paga, mesmo que o estado mude entretanto", async () => {
    const a = makeDeps(makeCase(), makeOrder());
    assert.equal((await runCompensation(a.deps, { caseId: "x", confirm: true, onlySettle: true, now: NOW })).done, false);
    assert.deepEqual([a.log.calls, a.log.status], [[], "confirmada"]);
  });
  it("falha incerta fica reservada; depois lê-se o Shopify antes de decidir", async () => {
    const startedAt = new Date("2026-12-18T13:00:00Z");
    const first = makeDeps(makeCase(), makeOrder(), { ok: false, certain: false, error: "timeout" });
    await run(first.deps);
    assert.equal(first.log.status, "em_execucao");
    assert.match(first.log.error, /não se sabe se ficou feita/);
    await run(first.deps);
    assert.deepEqual(first.log.calls, ["refund"]);

    const existing = makeOrder({ refunded: 8.24, refunds: [{ id: "R9", amount: 8.24, createdAt: new Date("2026-12-18T13:00:05Z"), note: "" }] });
    const found = makeDeps(makeCase({ status: "em_execucao", startedAt }), existing);
    assert.equal((await run(found.deps)).done, true);
    assert.deepEqual([found.log.calls, found.log.status], [[], "executada"]);

    const none = makeDeps(makeCase({ status: "em_execucao", startedAt }), makeOrder());
    assert.equal((await run(none.deps)).done, false);
    assert.deepEqual([none.log.calls, none.log.status], [[], "confirmada"]);
  });
  it("não confunde um crédito antigo do mesmo valor com outro valor", async () => {
    const c = makeCase({ kind: "credito", percent: 50, amount: 41.22, status: "em_execucao", startedAt: new Date("2026-12-18T13:00:00Z") });
    const other = makeDeps(c, makeOrder(), undefined, [{ id: "C1", amount: 10 }]);
    await run(other.deps);
    assert.equal(other.log.status, "confirmada");
    const same = makeDeps(c, makeOrder(), undefined, [{ id: "C2", amount: 41.22 }]);
    assert.equal((await run(same.deps)).done, true);
  });
});

describe("crédito que o cliente já recebeu", () => {
  const c = makeCase({ kind: "credito", percent: 50, amount: 41.22 });
  it("não se dá segunda vez, nem sem conseguir ler os anteriores", async () => {
    const twice = makeDeps(c, makeOrder(), undefined, [{ id: "C1", amount: 41.22 }]);
    assert.match((await run(twice.deps)).message, /já recebeu um crédito/);
    const blind = makeDeps(c, makeOrder());
    blind.deps.readCredits = async () => { throw new Error("sem permissão"); };
    assert.match((await run(blind.deps)).message, /não foi possível ver/);
    assert.deepEqual([twice.log.calls, twice.log.status], [[], "falhada"]);
    assert.deepEqual([blind.log.calls, blind.log.status], [[], "confirmada"]);
  });
  it("sem crédito anterior desse valor, executa uma vez", async () => {
    const ok = makeDeps(c, makeOrder(), undefined, [{ id: "C1", amount: 10 }]);
    assert.equal((await run(ok.deps)).done, true);
    assert.deepEqual(ok.log.calls, ["credit"]);
  });
});

describe("compensação negociada pelo Emanuel na execução", () => {
  // Base negociada: 2 artigos de 30,00 € pagos numa encomenda de 82,43 €; 40% = 24,00 €.
  const negotiated = { kind: "reembolso_parcial" as const, percent: 40, amount: 24, baseAmount: 60, negotiatedAt: new Date("2026-12-18T09:00:00Z") };

  it("a conta usa a base negociada", () => {
    assert.equal(expectedAmount("reembolso_parcial", 40, makeOrder(), 60), 24);
    assert.equal(compBlocker(makeCase(negotiated), makeOrder()), null);
  });
  it("sem a marca, não executa (e não marca falhada)", () => {
    const b = compBlocker(makeCase({ ...negotiated, negotiatedAt: null }), makeOrder());
    assert.equal(b?.fatal, false);
    assert.match(b?.why ?? "", /negociada pelo Emanuel/);
    const off = compBlocker(makeCase({ percent: 40, amount: 32.97 }), makeOrder());
    assert.match(off?.why ?? "", /negociada pelo Emanuel/);
  });
  it("a base nunca passa o valor pago pelos artigos", () => {
    const b = compBlocker(makeCase({ ...negotiated, baseAmount: 90, amount: 36 }), makeOrder());
    assert.equal(b?.fatal, true);
    assert.match(b?.why ?? "", /passa o valor pago/);
  });
  it("executa o reembolso negociado com a marca", async () => {
    const { deps, log } = makeDeps(makeCase(negotiated), makeOrder());
    const r = await runCompensation(deps, { caseId: "x", confirm: true, now: NOW });
    assert.equal(r.done, true);
    assert.deepEqual(log.calls, ["refund"]);
  });
});
