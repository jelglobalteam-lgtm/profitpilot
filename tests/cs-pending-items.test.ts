import { test } from "node:test";
import assert from "node:assert/strict";
import { isPaymentIssue, pendingDecisions } from "../src/lib/cs-pending-items.ts";
import { observedDiffers, productCostHistory } from "../src/lib/cogs-variant-history.ts";

const base = { cases: 0, miaDraftIds: [], outbox: [], counterOffers: 0, invoiceMessages: [] };

test("quadro vazio quando nada precisa de decisão", () => {
  assert.deepEqual(pendingDecisions(base), []);
});

test("avisos de faturas: só os pagamentos chegam ao quadro", () => {
  assert.equal(isPaymentIssue("O saldo pré-pago de impostos da Mia está negativo (-3,00 €). Falta uma recarga."), true);
  assert.equal(isPaymentIssue("INF-1 venceu há 2 dia(s) e não está paga: a agência pausa as campanhas Google se não for paga."), true);
  assert.equal(isPaymentIssue("A Mia enviou na conversa a fatura X e ainda não foi importada. Importe o PDF."), false);
  assert.equal(isPaymentIssue("Faltam faturas da Mia das encomendas #10 a #12."), false);
  const items = pendingDecisions({ ...base, invoiceMessages: ["A Mia enviou na conversa a fatura X", "INF-1 venceu há 3 dia(s) e não está paga"] });
  assert.deepEqual(items.map((i) => [i.key, i.count, i.label]), [["pagamentos", 1, "pagamento por fazer"]]);
});

test("mensagens à Mia: fila por aprovar mais rascunhos fora da fila, sem contar duas vezes", () => {
  const items = pendingDecisions({
    ...base,
    cases: 8,
    miaDraftIds: ["a", "b"],
    outbox: [
      { status: "por_aprovar", miaMessageIds: ["a"] },
      { status: "falhou", miaMessageIds: [] },
    ],
  });
  assert.deepEqual(items.map((i) => [i.key, i.count, i.label]), [
    ["casos", 8, "casos de clientes"],
    ["mia", 2, "mensagens à Mia"],
  ]);
});

const d = (s: string) => new Date(s);

test("COGS: tamanhos com preços diferentes não são mudança de preço", () => {
  const h = productCostHistory([
    { cost: 21.75, from: d("1970-01-01"), variantId: "s" },
    { cost: 22.22, from: d("1970-01-01"), variantId: "xl" },
    { cost: 21.75, from: d("1970-01-01"), variantId: "m" },
  ]);
  assert.equal(h.lastChange, null);
  assert.equal(observedDiffers({ price: 21.75, at: d("2026-11-27") }, h, h.current), false);
});

test("COGS: a mesma variante a mudar de preço conta", () => {
  const h = productCostHistory([
    { cost: 14.32, from: d("1970-01-01"), variantId: "v" },
    { cost: 18.25, from: d("2026-11-29"), variantId: "v" },
  ]);
  assert.deepEqual(h.lastChange, { from: 14.32, to: 18.25, at: d("2026-11-29") });
  assert.equal(h.current, 18.25);
});

test("COGS: observação mais antiga do que a última mudança fica ultrapassada", () => {
  const h = productCostHistory([
    { cost: 18.43, from: d("1970-01-01"), variantId: "a" },
    { cost: 22.07, from: d("1970-01-01"), variantId: "b" },
    { cost: 18.43, from: d("2026-11-29"), variantId: "b" },
  ]);
  assert.equal(h.current, 18.43);
  assert.equal(observedDiffers({ price: 22.07, at: d("2026-11-11") }, h, h.current), false);
  assert.equal(observedDiffers({ price: 22.07, at: d("2026-12-05") }, h, h.current), true);
});
