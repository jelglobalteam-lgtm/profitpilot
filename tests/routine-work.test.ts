import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  balanceWork,
  costPerDay,
  isStalled,
  lauraWork,
  newMailSince,
  provenAt,
  storeWork,
  validationWork,
  waitingForLaura,
  type PartFact,
  type StoreRun,
  type ValidationFacts,
  type WorkCase,
  type WorkChange,
} from "@/lib/routine-work-core";

const NOW = new Date("2026-12-24T17:20:00Z");
const ago = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const kase = (o: Partial<WorkCase> = {}): WorkCase => ({
  store: "essenza-vera", status: "a_aguardar_cliente", decision: "aprovado", decidedAt: ago(30), updatedAt: ago(29), reply: "Gentile cliente, grazie.", timeline: [], sentAt: ago(29),
  issueType: "outro", emailFiledAt: ago(29), cancelSecondDueAt: null, followUp: null, addressChange: null, addressAdjusted: null, exchangeDraft: null, compensation: null, ...o,
});
const run: StoreRun = { startedAt: ago(8), finishedAt: ago(7.9), inboxLeft: 0 };
const store = (o: { cases?: WorkCase[]; changes?: WorkChange[]; run?: StoreRun | null; newMail?: number; handoff?: boolean } = {}) =>
  storeWork({ cases: [kase()], changes: [], run, certainAt: ago(8.01), newMail: 0, handoff: false, ...o }, NOW);
const one = (o: Partial<WorkCase>) => store({ cases: [kase(o)] });
const entry = (summary: string, h = 1) => ({ at: ago(h), summary });

describe("trabalho de uma loja", () => {
  it("sem nada por fazer, não há motivo", () => assert.deepEqual(store(), []));

  it("emails novos, ou que a última execução deixou", () => {
    assert.deepEqual(store({ newMail: 2 }), ["emails por tratar"]);
    assert.deepEqual(store({ run: { ...run, inboxLeft: 3 } }), ["emails por tratar"]);
  });

  it("rejeitada e sem proposta, mas só com o caso aberto", () => {
    assert.equal(one({ decision: "rejeitado", status: "para_aprovar" }).length, 1);
    assert.deepEqual(one({ decision: "rejeitado", status: "resolvido" }), []);
    assert.deepEqual(one({ decision: "escalado", status: "escalar" }), ["caso escalado com uma nota por tratar"]);
    assert.deepEqual(one({ decision: "escalado", status: "a_aguardar_fornecedor" }), [], "a rotina já lhe pegou");
    assert.deepEqual(one({ decision: null, status: "escalar", reply: "[Sem resposta proposta: falta ler]" }), ["caso sem resposta proposta"]);
  });

  it("segunda resposta de cancelamento só depois da hora e sem proposta", () => {
    const c = { cancelSecondDueAt: ago(1), sentAt: ago(5), decidedAt: ago(5) };
    assert.equal(one(c).length, 1);
    assert.deepEqual(one({ ...c, cancelSecondDueAt: ago(-1) }), []);
    assert.deepEqual(one({ ...c, status: "para_aprovar", decision: null }), []);
    assert.deepEqual(one({ ...c, sentAt: ago(0.5) }), []);
  });

  it("morada, seguimento, troca e arrumação por acabar", () => {
    assert.equal(one({ addressChange: { receivedAt: ago(3), completedAt: null } }).length, 1);
    assert.deepEqual(one({ addressChange: { receivedAt: ago(3), completedAt: ago(2) } }), []);
    assert.equal(one({ followUp: { dueAt: ago(1), doneAt: null } }).length, 1);
    assert.deepEqual(one({ followUp: { dueAt: ago(-24), doneAt: null } }), []);
    assert.deepEqual(one({ followUp: { dueAt: ago(1) }, status: "para_aprovar", decision: null }), []);
    assert.equal(one({ exchangeDraft: { invoiceUrl: "" } }).length, 1);
    assert.deepEqual(one({ exchangeDraft: { invoiceUrl: "https://exemplo.com" } }), []);
    assert.equal(one({ decision: "nao_responder", status: "resolvido", emailFiledAt: null }).length, 1);
  });

  it("morada ajustada sem aviso, se nada saiu desde então", () => {
    const c = { issueType: "alteracao_morada", addressAdjusted: { done: true, at: ago(10), customerNotifiedAt: null } };
    assert.equal(one({ ...c, sentAt: ago(20) }).length, 1);
    assert.deepEqual(one({ ...c, sentAt: ago(5) }), []);
  });

  it("alterações: um problema antigo fica para a manhã, um novo chama", () => {
    const change = (o: Partial<WorkChange>): WorkChange => ({ store: "essenza-vera", status: "problema", updatedAt: ago(1), doneAt: null, ...o });
    assert.equal(store({ changes: [change({})] }).length, 1);
    assert.deepEqual(store({ changes: [change({ updatedAt: ago(30) })] }), []);
    assert.equal(store({ changes: [change({ status: "em_curso", updatedAt: ago(2) })] }).length, 1);
    assert.deepEqual(store({ changes: [change({ status: "em_curso", updatedAt: ago(0.5) }), change({ status: "validada" })] }), []);
  });

  it("execução a meio, ou loja sem nenhuma, chama; recado também", () => {
    assert.equal(store({ run: { startedAt: ago(2), finishedAt: ago(20) } }).length, 1);
    assert.deepEqual(store({ run: { startedAt: ago(0.5), finishedAt: ago(20) } }), []);
    assert.deepEqual(store({ run: { startedAt: ago(20), finishedAt: ago(19.9), inboxLeft: 0 } }), ["a execução certa de hoje não correu"]);
    assert.equal(store({ run: null }).length, 2);
    assert.ok(store({ run: { startedAt: ago(-3), finishedAt: ago(-2), inboxLeft: 0 } }).includes("hora da última execução gravada no futuro"));
    assert.equal(store({ handoff: true }).length, 1);
  });

  it("emails novos contam desde a última execução; parados são os que ela já lá tinha, até um dia", () => {
    assert.equal(newMailSince(run, NOW).getTime(), ago(8).getTime() - 600_000);
    // Uma hora gravada muito depois da marcada não esconde o que chegou entretanto.
    assert.equal(newMailSince({ startedAt: ago(5) }, NOW, ago(8)).getTime(), ago(8).getTime() + 1_200_000);
    assert.equal(newMailSince({ startedAt: ago(-3) }, NOW).getTime(), NOW.getTime() - 600_000);
    assert.equal(isStalled(ago(9), run, NOW), true);
    assert.equal(isStalled(ago(7), run, NOW), false);
    assert.equal(isStalled(ago(40), run, NOW), false);
  });
});

describe("prova de que a tarefa correu", () => {
  it("só dentro dos 45 minutos seguintes", () => {
    assert.deepEqual(provenAt(ago(5), [ago(6), ago(4.8)]), ago(4.8));
    assert.equal(provenAt(ago(5), [ago(6), ago(4)]), null);
  });
});

describe("avisos à Laura", () => {
  const part = (number: string, o: Partial<PartFact> = {}): PartFact => ({ store: "loja-exemplo", number, status: "processing", paid: true, item: `Artigo ${number}`, tracking: "", localTracking: "", shippedOn: "", ...o });
  it("duas partes de produtos diferentes, uma por pagar, nenhuma expedida", () => {
    assert.equal(lauraWork([part("1001-A"), part("1001-B", { paid: false })]).length, 1);
    assert.deepEqual(lauraWork([part("1001-A"), part("1001-B")]), []);
    assert.deepEqual(lauraWork([part("1001-A", { paid: false })]), []);
    assert.deepEqual(lauraWork([part("1001-A", { item: "Igual" }), part("1001-B", { item: "igual ", paid: false })]), []);
    assert.deepEqual(lauraWork([part("1001-A", { tracking: "X1" }), part("1001-B", { paid: false })]), []);
    assert.deepEqual(lauraWork([part("1001-A"), part("1001-B", { paid: false, status: "Cancelled" })]), []);
    // A proteção de envio nunca se cota: não há nada para a Laura aceitar.
    assert.deepEqual(lauraWork([part("1001-A", { item: "Protezione Spedizione / Default", paid: false }), part("1001-B")]), []);
    // O mesmo número em duas lojas são duas encomendas.
    assert.deepEqual(lauraWork([part("1001-A"), part("1001-B", { paid: false, store: "outra" })]), []);
  });
});

describe("casos à espera da Laura", () => {
  it("por perguntar, perguntado, decidido e perguntado outra vez", () => {
    const wait = entry("À ESPERA DA LAURA: aceitar? sem custo", 3);
    const asked = entry("Pergunta feita no grupo, 24/12 às 15:20.", 2);
    const done = entry("Decisão da Laura no grupo, 24/12 às 16:20: «sim». sem custo", 1);
    assert.equal(waitingForLaura([entry("Pergunta feita no grupo, 23/12")]), null);
    assert.deepEqual(waitingForLaura([wait]), { askedAt: null });
    assert.deepEqual(waitingForLaura([wait, asked]), { askedAt: ago(2).getTime() });
    assert.equal(waitingForLaura([wait, asked, done]), null);
    assert.deepEqual(waitingForLaura([wait, asked, done, wait]), { askedAt: null });
  });
});

describe("trabalho da validação", () => {
  const facts = (o: Partial<ValidationFacts> = {}): ValidationFacts => ({
    cases: [kase()], changes: [], reviewedAt: ago(8), sweptAt: ago(7), fullReviewAt: ago(8), fullReviewDueAt: ago(8.01), runs: [run], dates: [], stalledMail: 0, miaToApproveAt: null, miaUnhandled: [], lauraSaidAt: null, handoff: false, ...o,
  });
  const v = (o: Partial<ValidationFacts> = {}) => validationWork(facts(o), NOW);
  const c = (o: Partial<WorkCase>) => v({ cases: [kase(o)] });

  it("sem nada por conferir, não há motivo", () => assert.deepEqual(v(), []));
  it("propostas novas, menos as que ela própria escreveu", () => {
    const p = { decision: null, status: "para_aprovar", updatedAt: ago(1) };
    assert.deepEqual(c(p), ["propostas novas por rever"]);
    assert.deepEqual(c({ ...p, updatedAt: ago(9) }), []);
    assert.deepEqual(c({ ...p, timeline: [entry("Proposta conferida pelo chefe")] }), []);
    assert.equal(c({ ...p, timeline: [entry("Proposta conferida pelo chefe", 2), entry("Proposta escrita")] }).length, 1);
  });
  it("compensações, até estarem conferidas com o mesmo valor", () => {
    const comp = { status: "proposta", amount: 1234.56 };
    assert.equal(c({ compensation: comp }).length, 1);
    assert.deepEqual(c({ compensation: comp, timeline: [entry("Compensação conferida pelo chefe: 1.234,56 (conta)")] }), []);
    assert.deepEqual(c({ compensation: comp, timeline: [entry("Compensação conferida pelo chefe: 1234.56.")] }), []);
    assert.deepEqual(c({ compensation: comp, timeline: [entry("Valor da compensação corrigido pelo chefe: 90,00 para 1.234,56 (conta)")] }), []);
    assert.equal(c({ compensation: comp, timeline: [entry("Compensação conferida pelo chefe: 90,00")] }).length, 1);
    assert.deepEqual(c({ compensation: { status: "executada", amount: 5 } }), []);
  });
  it("datas no futuro, em qualquer sítio", () => {
    assert.equal(c({ updatedAt: ago(-1), decision: "aprovado" }).length, 1);
    assert.equal(c({ timeline: [entry("x", -1)] }).length, 1);
    assert.equal(v({ dates: [ago(-1)] }).length, 1);
    assert.deepEqual(v({ dates: [ago(-0.01), null] }), []);
  });
  it("Laura: pergunta por fazer, e resposta dela depois da pergunta", () => {
    const wait = entry("À ESPERA DA LAURA: aceitar?", 5);
    const asked = [wait, entry("Pergunta feita no grupo, 24/12", 4)];
    assert.deepEqual(c({ timeline: [wait] }), ["pergunta à Laura por fazer"]);
    assert.deepEqual(c({ timeline: asked }), []);
    assert.equal(v({ cases: [kase({ timeline: asked })], lauraSaidAt: ago(3) }).length, 1);
    assert.deepEqual(v({ cases: [kase({ timeline: asked })], lauraSaidAt: ago(6) }), []);
  });
  it("mensagens à Mia alteradas, respostas presas, mensagens dela por tratar e emails parados", () => {
    assert.equal(v({ miaToApproveAt: ago(1) }).length, 1);
    assert.deepEqual(v({ miaToApproveAt: ago(9) }), []);
    assert.equal(v({ miaUnhandled: [ago(3)] }).length, 1);
    assert.deepEqual(v({ miaUnhandled: [ago(2)] }), []);
    assert.equal(v({ stalledMail: 1 }).length, 1);
    assert.equal(c({ status: "para_aprovar", decidedAt: ago(4), sentAt: ago(20) }).length, 1);
    assert.deepEqual(c({ status: "para_aprovar", decidedAt: ago(2), sentAt: ago(20) }), []);
    assert.deepEqual(c({ status: "para_aprovar", decidedAt: ago(4), sentAt: ago(20), cancelSecondDueAt: ago(-1) }), []);
  });
  it("uma verificação por dia, e às 16:30 tudo o que está por aprovar", () => {
    assert.deepEqual(v({ sweptAt: ago(24) }), ["verificação diária por fazer"]);
    const old = kase({ decision: null, status: "para_aprovar", updatedAt: ago(30) });
    assert.deepEqual(v({ cases: [old] }), []);
    assert.equal(v({ cases: [old], fullReviewDueAt: ago(1) }).length, 1);
    assert.deepEqual(v({ fullReviewDueAt: ago(1) }), []);
  });
});

describe("saldo da PrimeFlow", () => {
  // Um dia de custo de produto = 10.
  const read = (value: number, low = false) => ({ value, low });
  const work = (value: number, before: ReturnType<typeof read> | null, perDay = 10) => balanceWork(value, before, perDay)!;
  it("chama quando passa o limite ou desce muito, e não repete enquanto continuar abaixo", () => {
    assert.equal(work(-4, read(4)).reasons.length, 2);
    assert.deepEqual(work(-4, read(-2)), { low: true, reasons: ["saldo da PrimeFlow abaixo do limite"] });
    assert.deepEqual(work(-5, read(-4, true)), { low: true, reasons: [] });
    assert.equal(work(-10, read(-4, true)).reasons.length, 1);
    assert.equal(work(-4, null).reasons.length, 1);
    assert.deepEqual(work(2, read(6)).reasons, []);
    assert.deepEqual(work(50, null), { low: false, reasons: [] });
  });

  it("se for o limite a subir até ao saldo, também chama; sem custos não há medida", () => {
    assert.deepEqual(work(-4, null, 20), { low: false, reasons: [] });
    assert.equal(work(-4, read(-4)).reasons.length, 1);
    assert.equal(balanceWork(-4, read(4), 0), null);
    // Já avisado: o limite afastar-se e voltar não repete o aviso.
    assert.deepEqual(work(-4, read(-4, true), 20), { low: true, reasons: [] });
    assert.equal(work(0, read(-4, true)).low, false);
  });

  it("mede o custo por dia só pelas partes pagas que não se cancelaram", () => {
    const part = (paid: boolean, status: string) => ({ paid, status, quote: 7 });
    assert.equal(costPerDay([part(true, "In transit"), part(true, "Processing"), part(true, "Cancelled"), part(false, "Processing")], 14), 1);
  });
});
