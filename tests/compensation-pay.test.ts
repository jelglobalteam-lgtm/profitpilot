import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, readdirSync } from "node:fs";
import { sealCompensation } from "@/lib/approval-seal";
import { compensationNeeds } from "@/lib/compensation-hold";
import { payFilter, payStep, type PayInput } from "@/lib/compensation-pay-core";
import { compensationKey, sendNow, waitsForMoney } from "@/lib/cs-compensation";
import { revertFilter } from "@/lib/cs-revert-core";
import { pendingDecisions } from "@/lib/cs-pending-items";

process.env.ENCRYPTION_KEY = Buffer.alloc(32, 7).toString("base64");
const now = new Date("2026-01-10T12:00:00Z");
const comp = { kind: "reembolso_parcial", percent: 10, amount: 12.4, baseAmount: null, status: "proposta", startedAt: null };
const input = (k: Partial<PayInput["comp"]> = {}, over: Partial<PayInput> = {}): PayInput => ({
  comp: { ...comp, ...k }, sealed: false, store: "rivasylt-it", role: "owner", negotiated: false, seenAmount: "12.40", seenKey: compensationKey(comp), now, ...over,
});

test("só o proprietário, e só o valor e o tipo que viu", () => {
  assert.equal(payStep(input()).step, "confirmar");
  for (const role of ["admin", "editor", "viewer"]) assert.equal(payStep(input({}, { role })).step, "erro");
  assert.equal(payStep(input({ amount: 20 })).step, "erro");
  assert.equal(payStep(input({ percent: 20 })).step, "erro");
  assert.equal(payStep(input({ kind: "credito" })).step, "erro");
});

test("nunca duas vezes: feita, a meio, ou já confirmada", () => {
  assert.equal(payStep(input({ status: "executada" })).step, "erro");
  assert.equal(payStep(input({ status: "em_execucao", startedAt: new Date(now.getTime() - 60_000) })).step, "erro");
  // Depois de 10 minutos só se lê o Shopify: não se volta a pagar.
  assert.equal(payStep(input({ status: "em_execucao", startedAt: new Date(now.getTime() - 11 * 60_000) })).step, "conferir");
  // Com o selo, segue a mesma confirmação (e a mesma chave no Shopify); sem ele, confirma-se de novo.
  assert.equal(payStep(input({ status: "confirmada" }, { sealed: true })).step, "fazer");
  assert.equal(payStep(input({ status: "confirmada" })).step, "confirmar");
  assert.equal(payStep(input({ status: "falhada" }, { sealed: true })).step, "confirmar");
});

test("a confirmação só grava sobre a compensação que se leu", () => {
  assert.deepEqual(Object.keys(payFilter(comp)).sort(), ["amount", "baseAmount", "kind", "percent", "status"].map((k) => `compensation.${k}`));
});

test("reverter uma aprovação não toca numa devolução que mudou entretanto", () => {
  const c = { decision: "aprovado", status: "para_aprovar" };
  assert.equal(revertFilter({ ...c, compensation: { status: "confirmada" } })["compensation.status"], "confirmada");
  assert.equal(revertFilter({ ...c, compensation: null })["compensation.status"], null);
  assert.equal(revertFilter(c)["compensation.status"], null);
});

const confirmedAt = new Date("2026-01-10T11:00:00Z");
const sealed = (at: Date) => ({ ...comp, status: "confirmada", confirmedAt: at, approvalSeal: sealCompensation({ caseId: "1", ...comp, confirmedAt: at }) });
const needs = (compensation: object | null, over: object = {}) => compensationNeeds({ id: "1", status: "para_aprovar", decision: "aprovado", proposedReply: "", compensation, ...over }, now);

test("«Para decidir» mostra a devolução que não avança sem ele, com o motivo", () => {
  assert.match(needs({ ...comp, status: "falhada", error: "a Shopify recusou (x)." })!, /recusou/);
  assert.match(needs({ ...comp, status: "falhada", error: "x" }, { status: "a_aguardar_cliente" })!, /Não foi feita/);
  assert.equal(needs({ ...comp, status: "falhada" }, { status: "resolvido" }), null);
  assert.match(needs({ ...comp, status: "em_execucao", startedAt: new Date(now.getTime() - 11 * 60_000) })!, /Nada se repete/);
  assert.equal(needs({ ...comp, status: "em_execucao", startedAt: now }), null);
  assert.equal(needs(sealed(confirmedAt)), null);
  assert.match(needs(sealed(new Date("2026-01-09T11:00:00Z")))!, /mais de um dia/);
  assert.match(needs({ ...sealed(confirmedAt), amount: 20 })!, /mudou depois/);
  assert.equal(needs({ ...comp, status: "executada" }), null);
  assert.equal(needs(null), null);
});

test("um email aprovado para sair já não espera por ele; sem essa marca, sim", () => {
  assert.equal(needs(comp, { moneyChoice: sendNow(comp) }), null);
  assert.match(needs(comp, { moneyChoice: "espera" })!, /espera por esta devolução/);
  // Com a aprovação sem valer, só se pede para aprovar outra vez.
  assert.equal(needs(comp, { replyHold: "motivo" }), null);
  assert.match(needs(comp)!, /espera por esta devolução/);
  // Ainda por aprovar, já está em «casos de clientes».
  assert.equal(needs(comp, { decision: null }), null);
});

test("«Enviar já» vale só para a devolução que ele viu, e nunca com ela a meio", () => {
  const now1 = sendNow(comp);
  for (const status of ["proposta", "falhada"]) assert.equal(waitsForMoney({ ...comp, status }, now1), false);
  for (const change of [{ amount: comp.amount + 1 }, { percent: 60 }, { status: "confirmada" }, { status: "em_execucao" }]) assert.equal(waitsForMoney({ ...comp, ...change }, now1), true, JSON.stringify(change));
  for (const choice of ["", "espera"]) assert.equal(waitsForMoney(comp, choice), true);
  assert.equal(waitsForMoney({ ...comp, status: "executada" }, "espera"), false);
  assert.equal(waitsForMoney(null, ""), false);
  for (const choice of ["espera", now1]) assert.equal(waitsForMoney(null, choice), true);
});

test("um caso com a devolução parada conta numa só linha", () => {
  const { items } = pendingDecisions({
    cases: [{ id: "1", ref: "#1001", question: "", at: null }, { id: "2", ref: "#1002", question: "", at: null }],
    heldCompensations: [{ id: "1", ref: "#1001", amount: 5, reason: "x", at: null }],
    miaDrafts: [], outbox: [], counterOffers: [], invoiceMessages: [],
  });
  assert.deepEqual(items.map((i) => [i.key, i.caseIds]), [["compensacoes", ["1"]], ["casos", ["2"]]]);
});

/** O botão é a única confirmação: nada fora do ecrã do atendimento a pode chamar. */
test("nenhuma rota nem conector chega ao botão que devolve", () => {
  const root = new URL("../src/", import.meta.url).pathname;
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((f) => /\.tsx?$/.test(f));
  const using = files.filter((f) => /payCompensationAction|payCaseCompensation|sealCompensation\(/.test(readFileSync(root + f, "utf8"))).sort();
  assert.deepEqual(using, [
    "app/(app)/operacao/atendimento/actions.ts",
    "app/(app)/operacao/atendimento/compensation-box.tsx",
    "lib/approval-seal.ts",
    "lib/compensation-hold.ts",
    "lib/compensation-run.ts",
  ].filter((f) => using.includes(f)));
  assert.ok(using.includes("app/(app)/operacao/atendimento/actions.ts"));
});
