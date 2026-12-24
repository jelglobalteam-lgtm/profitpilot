import { test } from "node:test";
import assert from "node:assert/strict";
import { isPaymentIssue, pendingDecisions, pendingHref } from "../src/lib/cs-pending-items.ts";
import { observedDiffers, productCostHistory } from "../src/lib/cogs-variant-history.ts";

const base = { cases: [], miaDrafts: [], outbox: [], counterOffers: [], invoiceMessages: [] };

test("quadro vazio quando nada precisa de decisão", () => {
  assert.deepEqual(pendingDecisions(base), { items: [], notForYou: [] });
});

test("avisos de faturas: só os pagamentos chegam ao quadro", () => {
  assert.equal(isPaymentIssue("O saldo pré-pago de impostos da Mia está negativo (-3,00 €). Falta uma recarga."), true);
  assert.equal(isPaymentIssue("INF-1 venceu há 2 dia(s) e não está paga: a agência pausa as campanhas Google se não for paga."), true);
  assert.equal(isPaymentIssue("A Mia enviou na conversa a fatura X e ainda não foi importada. Importe o PDF."), false);
  assert.equal(isPaymentIssue("Faltam faturas da Mia das encomendas #10 a #12."), false);
  const { items, notForYou } = pendingDecisions({ ...base, invoiceMessages: ["A Mia enviou na conversa a fatura X", "INF-1 venceu há 3 dia(s) e não está paga"] });
  assert.deepEqual(items.map((i) => [i.key, i.count, i.label]), [["pagamentos", 1, "pagamento por fazer"]]);
  assert.deepEqual(notForYou.map((n) => [n.key, n.count]), [["faturas", 1]]);
});

test("faturas à espera do extrato ficam numa linha própria, fora dos pagamentos por fazer", () => {
  const { items, notForYou } = pendingDecisions({
    ...base,
    invoiceMessages: ["INF-1 venceu há 30 dia(s) e não está paga", "INF-2 (10.00 USD) à espera de confirmação do pagamento: o extrato do banco ainda não chegou a estas datas."],
  });
  assert.deepEqual(items.map((i) => [i.key, i.count, i.label]), [["confirmar", 1, "pagamento por confirmar"], ["pagamentos", 1, "pagamento por fazer"]]);
  assert.deepEqual(notForYou, []);
});

test("mensagens à Mia: fila por aprovar mais rascunhos fora da fila, sem contar duas vezes; casos do mais antigo", () => {
  const { items } = pendingDecisions({
    ...base,
    cases: [
      { ref: "#2", question: "", at: "2026-12-20T10:00:00Z" },
      { ref: "#1", question: "Aprovar? Encomenda de 28/11. Mais texto.", at: "2026-12-19T10:00:00Z" },
    ],
    miaDrafts: [
      { id: "a", ref: "#9", text: "Olá Mia", at: "2026-12-19T00:00:00Z" },
      { id: "b", ref: "#8", text: "Olá Mia, outra", at: "2026-12-18T00:00:00Z" },
    ],
    outbox: [
      { status: "por_aprovar", miaMessageIds: ["a"], reason: "Entrega falhada", text: "", at: "2026-12-20T00:00:00Z" },
      { status: "falhou", miaMessageIds: [], reason: "", text: "x", at: null },
    ],
  });
  assert.deepEqual(items.map((i) => [i.key, i.count, i.label]), [
    ["casos", 2, "casos de clientes"],
    ["mia", 2, "mensagens à Mia"],
  ]);
  assert.equal(items[0].oldestAt, "2026-12-19T10:00:00Z");
  assert.deepEqual(items[0].details.map((d) => [d.ref, d.text]), [
    ["#1", "Aprovar? Encomenda de 28/11. Mais texto."],
    ["#2", "Aprovar a resposta proposta."],
  ]);
  assert.deepEqual(items[1].details.map((d) => d.ref), ["#8", "WhatsApp"]);
});

test("texto curto corta num espaço", async () => {
  const { shortText } = await import("../src/lib/cs-pending-items.ts");
  const t = shortText("palavra ".repeat(30), 40);
  assert.ok(t.length <= 40);
  assert.ok(t.endsWith("palavra…"));
});

test("explicação: trabalho que não precisa do Emanuel", () => {
  const { items, notForYou } = pendingDecisions({ ...base, quotesToRequest: 5, priceIncreases: 0, pricesToConfirm: 1 });
  assert.equal(items.length, 0);
  assert.deepEqual(notForYou.map((n) => [n.key, n.count]), [["cotacoes", 5], ["confirmar", 1]]);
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

test("a linha da Mia leva à página WhatsApp; as outras ao separador do Atendimento", () => {
  assert.equal(pendingHref("mia"), "/operacao/whatsapp#mensagens");
  assert.equal(pendingHref("casos"), "/operacao/atendimento?tab=casos");
});

test("cada linha de casos abre só os casos que conta, e nenhum caso está em duas linhas (Emanuel, 23/12/2026)", () => {
  const at = "2026-12-23T20:00:00.000Z";
  const { items } = pendingDecisions({
    ...base,
    cases: Array.from({ length: 7 }, (_, n) => ({ id: `c${n}`, ref: "#1001", question: "", at })),
    heldCompensations: [{ id: "k1", ref: "#1002", amount: 5, reason: "", at }],
    lateNews: [{ id: "n1", ref: "#1003", text: "", at }, { id: "c0", ref: "#1001", text: "", at }],
  });
  for (const i of items) assert.equal(i.caseIds?.length, i.count, i.key);
  const ids = items.flatMap((i) => i.caseIds ?? []);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(new Set(items.map((i) => pendingHref(i.tab, i.key))).size, items.length);
  assert.equal(pendingHref("casos", "compensacoes"), "/operacao/atendimento?tab=casos&so=compensacoes");
  assert.equal(pendingHref("precos"), "/operacao/atendimento?tab=precos");
});

test("perguntas em casos à espera contam no quadro e levam a «Prazos e alertas»", () => {
  const r = pendingDecisions({
    ...base,
    cases: [{ id: "a", ref: "#1001", question: "", at: "2026-12-20T10:00:00Z" }],
    waitingQuestions: [
      { id: "a", ref: "#1001", question: "Repetida", at: "2026-12-20T10:00:00Z" },
      { id: "b", ref: "#1002", question: "Reenviar ou reembolsar?", at: "2026-12-21T10:00:00Z" },
      { id: "c", ref: "#1003", question: "  ", at: null },
    ],
  });
  const line = r.items.find((x) => x.key === "perguntas");
  assert.equal(line?.count, 1);
  assert.equal(line?.tab, "prazos");
  assert.equal(line?.details[0].ref, "#1002");
  assert.equal(pendingHref(line!.tab, line!.key), "/operacao/atendimento?tab=prazos");
});
