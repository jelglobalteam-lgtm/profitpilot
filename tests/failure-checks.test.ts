import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RULES_WAIT } from "@/lib/mia-rules-core";
import {
  caseFindings,
  SENT_ENTRY,
  emptyReport,
  mergeReport,
  miaFindings,
  orderFindings,
  outboxFindings,
  reviewFindings,
  routineFindings,
  summarize,
  type CaseFact,
  type Finding,
  type OutboxFact,
} from "@/lib/failure-checks-core";

const NOW = new Date("2026-12-22T18:00:00Z");
const ago = (hours: number) => new Date(NOW.getTime() - hours * 3_600_000);

const kase = (o: Partial<CaseFact>): CaseFact => ({
  id: "c1",
  orderNumber: "#1",
  store: "Loja",
  status: "a_aguardar_cliente",
  decision: "",
  decidedAt: null,
  sentAt: ago(1),
  customerAt: ago(5),
  tail: [],
  question: "",
  followReason: "",
  followDoneAt: null,
  compensation: "",
  cancelSecondDueAt: null,
  ...o,
});
const checks = (f: Finding[]) => f.map((x) => x.check);

describe("controlo de falhas: casos", () => {
  it("promessa em aberto só conta depois de 48 h", () => {
    assert.deepEqual(checks(caseFindings(kase({ sentAt: ago(49), followReason: "Enviar rastreio", customerAt: ago(60) }), NOW)), ["promessa"]);
    assert.deepEqual(caseFindings(kase({ sentAt: ago(47), followReason: "Enviar rastreio", customerAt: ago(60) }), NOW), []);
  });
  it("promessa que só ficou escrita na cronologia", () => {
    const tail = ["A promessa de enviar a tabela continua por cumprir."];
    assert.deepEqual(checks(caseFindings(kase({ sentAt: ago(100), customerAt: ago(120), tail }), NOW)), ["promessa"]);
  });
  it("seguimento fechado minutos depois do envio; fechado dias depois está certo", () => {
    const base = { sentAt: ago(72), customerAt: ago(80), followReason: "Estamos a verificar com o transportador" };
    assert.deepEqual(checks(caseFindings(kase({ ...base, followDoneAt: ago(71.95) }), NOW)), ["seguimento_fechado_cedo"]);
    assert.deepEqual(caseFindings(kase({ ...base, followDoneAt: ago(20) }), NOW), []);
  });
  it("pergunta escondida apanha-se mesmo num caso já aprovado", () => {
    const c = kase({ status: "a_aguardar_fornecedor", decision: "aprovado", decidedAt: ago(3), question: "Reenviar?" });
    assert.deepEqual(checks(caseFindings(c, NOW)), ["pergunta_escondida"]);
    assert.deepEqual(caseFindings(kase({ status: "para_aprovar", question: "Reenviar?" }), NOW), []);
  });
  it("aprovada fora dos estados de envio aparece logo, sem esperar 2 h", () => {
    const c = { decision: "aprovado", decidedAt: ago(0.5), sentAt: ago(30), customerAt: null };
    assert.deepEqual(checks(caseFindings(kase({ ...c, status: "a_aguardar_fornecedor" }), NOW)), ["aprovada_presa"]);
    assert.deepEqual(caseFindings(kase({ ...c, status: "para_aprovar" }), NOW), []);
  });
  it("só um email ao cliente conta como envio, não o pedido à Mia", () => {
    const sent = (t: string) => new RegExp(SENT_ENTRY, "is").test(t);
    for (const t of ["Resposta aprovada enviada pela ligação de email, no mesmo fio.", "Message sent successfully", "Resposta enviada ao cliente.\nPedido à Mia por responder."]) assert.equal(sent(t), true, t);
    for (const t of ["Pedido enviado à Mia pelo WhatsApp. A aguardar resposta.", "Pedido enviado à Mia (detetado na conversa importada).", "Rotina: resposta aprovada não enviada, falta a compensação.", "Não foi enviada resposta."]) assert.equal(sent(t), false, t);
  });
  it("aprovada que não saiu, também sem nenhum envio anterior", () => {
    const c = { status: "a_aguardar_fornecedor", decision: "aprovado", decidedAt: ago(3), customerAt: null };
    assert.deepEqual(checks(caseFindings(kase({ ...c, sentAt: ago(30) }), NOW)), ["aprovada_presa"]);
    assert.deepEqual(checks(caseFindings(kase({ ...c, sentAt: null }), NOW)), ["aprovada_presa"]);
    assert.deepEqual(caseFindings(kase({ ...c, sentAt: ago(2.5) }), NOW), []);
    assert.deepEqual(caseFindings(kase({ ...c, sentAt: null, status: "resolvido" }), NOW), []);
  });
  it("cliente sem resposta, menos os agradecimentos", () => {
    assert.deepEqual(checks(caseFindings(kase({ sentAt: ago(10), customerAt: ago(3) }), NOW)), ["cliente_sem_resposta"]);
    assert.deepEqual(caseFindings(kase({ sentAt: ago(10), customerAt: ago(3), tail: ["Cliente agradece (R6)."] }), NOW), []);
  });
  it("um caso à espera da Laura não é um cliente esquecido, até ela decidir", () => {
    const c = { sentAt: ago(10), customerAt: ago(3) };
    assert.deepEqual(caseFindings(kase({ ...c, laura: ["À ESPERA DA LAURA: aceitar?"] }), NOW), []);
    assert.deepEqual(checks(caseFindings(kase({ ...c, laura: ["À ESPERA DA LAURA: aceitar?", "Decisão da Laura no grupo: «sim»"] }), NOW)), ["cliente_sem_resposta"]);
  });
  it("compensação presa e segunda resposta de cancelamento", () => {
    assert.deepEqual(checks(caseFindings(kase({ status: "resolvido", compensation: "falhada" }), NOW)), ["compensacao_presa"]);
    const c = { status: "para_aprovar", sentAt: ago(30), customerAt: ago(40) };
    assert.deepEqual(checks(caseFindings(kase({ ...c, cancelSecondDueAt: ago(13) }), NOW)), ["cancelamento_atrasado"]);
    assert.deepEqual(caseFindings(kase({ ...c, cancelSecondDueAt: ago(2) }), NOW), []);
  });
});

describe("controlo de falhas: Mia, fila, encomendas e pontos", () => {
  it("mensagens à Mia", () => {
    const m = { id: "m", orderNumber: "#2" };
    assert.deepEqual(checks(miaFindings({ ...m, status: "rascunho", createdAt: ago(5) }, NOW)), ["mia_por_enviar"]);
    assert.deepEqual(miaFindings({ ...m, status: "rascunho", createdAt: ago(3) }, NOW), []);
    assert.deepEqual(checks(miaFindings({ ...m, status: "enviada", createdAt: ago(73) }, NOW)), ["mia_sem_fecho"]);
    assert.deepEqual(miaFindings({ ...m, status: "respondida", createdAt: ago(200) }, NOW), []);
  });
  it("fila do WhatsApp e dinheiro", () => {
    const o: OutboxFact = { id: "o", status: "enviada", category: "dinheiro", kind: "", createdAt: ago(30), approvedAt: ago(30), sentAt: ago(29), openMiaMessages: null };
    assert.deepEqual(checks(outboxFindings(o, NOW)), ["dinheiro_sem_resposta"]);
    assert.deepEqual(outboxFindings({ ...o, openMiaMessages: 0 }, NOW), []);
    // Segurada até se comparar o que a Mia escreveu: espera até 2 h, só depois conta como presa.
    const held = { ...o, status: "aprovada", sentAt: null, error: RULES_WAIT };
    assert.deepEqual(outboxFindings({ ...held, approvedAt: ago(1.5) }, NOW), []);
    assert.deepEqual(checks(outboxFindings({ ...held, approvedAt: ago(1.5), error: "" }, NOW)), ["fila_whatsapp"]);
    assert.deepEqual(checks(outboxFindings({ ...held, approvedAt: ago(3.5) }, NOW)), ["fila_whatsapp"]);
    assert.deepEqual(outboxFindings({ ...o, category: "operacional" }, NOW), []);
    assert.deepEqual(checks(outboxFindings({ ...o, status: "aprovada", sentAt: null, approvedAt: ago(2) }, NOW)), ["fila_whatsapp"]);
    assert.deepEqual(outboxFindings({ ...o, status: "aprovada", sentAt: null, approvedAt: ago(0.5) }, NOW), []);
  });
  it("encomendas e pontos", () => {
    const o = { id: "e", name: "#3", store: "Loja", orderDate: ago(100), financialStatus: "PAID", fulfillmentStatus: "UNFULFILLED", missingCost: true };
    assert.deepEqual(checks(orderFindings(o, NOW)), ["sem_custo", "por_expedir"]);
    assert.deepEqual(orderFindings({ ...o, orderDate: ago(70) }, NOW), []);
    assert.deepEqual(orderFindings({ ...o, financialStatus: "refunded", missingCost: false }, NOW), []);
    assert.deepEqual(checks(reviewFindings({ id: "r", title: "Ponto", createdAt: ago(24 * 8) }, NOW)), ["pontos_por_avaliar"]);
  });
});

describe("controlo de falhas: rotinas", () => {
  const r = { store: "marlow-and-co", startedAt: ago(2), finishedAt: ago(1.9), rulesReadAt: ago(1.99), note: "" };
  it("correu, acabou e leu as regras", () => assert.deepEqual(routineFindings(r, NOW), []));
  it("sem prova de ter lido as regras", () => {
    assert.deepEqual(checks(routineFindings({ ...r, rulesReadAt: null }, NOW)), ["rotina_sem_regras"]);
    assert.deepEqual(checks(routineFindings({ ...r, rulesReadAt: ago(24) }, NOW)), ["rotina_sem_regras"]);
    assert.deepEqual(checks(routineFindings({ ...r, note: "Ficheiros do projeto não acessíveis nesta execução." }, NOW)), ["rotina_sem_regras"]);
  });
  it("não correu ou ficou a meio", () => {
    assert.deepEqual(checks(routineFindings({ ...r, startedAt: ago(20), finishedAt: ago(19), rulesReadAt: ago(20) }, NOW)), ["rotina_parada"]);
    assert.deepEqual(checks(routineFindings({ ...r, finishedAt: ago(10), rulesReadAt: null }, NOW)), ["rotina_parada"]);
    assert.deepEqual(routineFindings({ ...r, startedAt: ago(0.5), finishedAt: ago(10), rulesReadAt: null }, NOW), []);
  });
  it("lançada pela app: não haver trabalho não é falha; lançada sem começar, é", () => {
    const old = { ...r, startedAt: ago(20), finishedAt: ago(19), rulesReadAt: ago(20) };
    assert.deepEqual(routineFindings({ ...old, quietAt: ago(3) }, NOW), []);
    assert.deepEqual(checks(routineFindings({ ...old, quietAt: ago(18) }, NOW)), ["rotina_parada"]);
    assert.deepEqual(checks(routineFindings({ ...old, quietAt: ago(3), launchedAt: ago(2) }, NOW)), ["rotina_parada"]);
    assert.deepEqual(routineFindings({ ...old, quietAt: ago(3), launchedAt: ago(1) }, NOW), []);
    assert.deepEqual(routineFindings({ ...r, launchedAt: ago(2.05) }, NOW), []);
  });
});

describe("controlo de falhas: relatório", () => {
  const found = miaFindings({ id: "m", orderNumber: "#2", status: "rascunho", createdAt: ago(5) }, NOW);
  const later = (h: number) => new Date(NOW.getTime() + h * 3_600_000);

  it("conta novas, resolvidas e as que continuam", () => {
    const a = mergeReport(emptyReport(), found, [], NOW);
    assert.equal(summarize(a, NOW).newCount, 1);
    let r = a;
    for (let h = 0.5; h <= 25; h += 0.5) r = mergeReport(r, found, [], later(h));
    assert.deepEqual([summarize(r, later(25)).newCount, summarize(r, later(25)).continuingCount], [0, 1]);
    const c = mergeReport(r, [], [], later(25.5));
    assert.match(summarize(c, later(25.5)).headline, /0 novas, 1 resolvida, 0 que continuam/);
  });
  it("uma parte que não se leu nunca parece resolvida", () => {
    const a = mergeReport(emptyReport(), found, [], NOW);
    const b = mergeReport(a, [], [{ source: "mia", error: "sem ligação" }], later(0.25));
    const s = summarize(b, later(0.25));
    assert.equal(s.groups[0].items.length, 1);
    assert.equal(s.resolvedCount, 0);
    assert.match(s.warnings[0], /Não se conseguiu ler: mia/);
  });
  it("avisa quando o próprio controlo não correu", () => {
    assert.equal(summarize(emptyReport(), NOW).stale, true);
    const a = mergeReport(emptyReport(), [], [], NOW);
    assert.equal(summarize(a, later(0.5)).stale, false);
    assert.match(summarize(a, later(2)).warnings[0], /parado desde/);
    // Depois de voltar a correr, o intervalo em falta continua dito durante 24 h.
    const b = mergeReport(a, [], [], later(3));
    assert.equal(summarize(b, later(3)).stale, false);
    assert.match(summarize(b, later(3)).warnings[0], /não correu entre/);
  });
  it("posta de lado não conta, continua visível e volta ao fim de 14 dias", () => {
    const a = { ...mergeReport(emptyReport(), found, [], NOW), dismissed: [{ key: found[0].key, reason: "Já respondida", at: NOW }] };
    const s = summarize(a, NOW);
    assert.deepEqual([s.newCount, s.groups.length, s.dismissed[0].reason], [0, 0, "Já respondida"]);
    assert.equal(summarize(a, later(24 * 15)).groups.length, 1);
  });
});
