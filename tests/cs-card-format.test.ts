import { test } from "node:test";
import assert from "node:assert/strict";
import { decisionPoints, headline, highlightParts, historyKind, splitSentences } from "@/lib/cs-card-format";

test("splitSentences não parte datas, valores nem abreviaturas", () => {
  const s = splitSentences("Custo de 37,40 € (já enviado a 18/12). Falar com o Sr. Silva amanhã; depois Confirmar 2,5 kg.");
  assert.deepEqual(s, ["Custo de 37,40 € (já enviado a 18/12).", "Falar com o Sr. Silva amanhã", "depois Confirmar 2,5 kg."]);
});

test("decisionPoints põe o pedido em destaque e o resto em tópicos", () => {
  const r = decisionPoints("Crédito de 50% aceite por escrito. Conta: 50% de 80,00 € = 40,00 €. Confirme a compensação. Aprova o envio?");
  assert.deepEqual(r.ask, ["Confirme a compensação.", "Aprova o envio?"]);
  assert.deepEqual(r.points, ["Crédito de 50% aceite por escrito.", "Conta: 50% de 80,00 € = 40,00 €."]);
});

test("decisionPoints mantém as opções numeradas juntas no pedido", () => {
  const r = decisionPoints("Cliente diz que já foi reembolsado. Decide: (1) aprovar assim; (2) reembolsar as luvas; (3) outra.");
  assert.deepEqual(r.ask, ["Decide: (1) aprovar assim; (2) reembolsar as luvas; (3) outra."]);
  assert.deepEqual(r.points, ["Cliente diz que já foi reembolsado."]);
});

test("decisionPoints sem pergunta devolve só tópicos", () => {
  const r = decisionPoints("Cliente aceita a troca. Encomenda provisória criada.");
  assert.equal(r.ask.length, 0);
  assert.equal(r.points.length, 2);
});

test("highlightParts destaca euros, percentagens e encomendas", () => {
  const strong = highlightParts("Reembolso de 10% (8,50 €) na #1000 e #D1.").filter((p) => p.strong).map((p) => p.text);
  assert.deepEqual(strong, ["10%", "8,50 €", "#1000", "#D1"]);
});

test("historyKind classifica as notas da cronologia", () => {
  assert.equal(historyKind({ role: "cliente", summary: "x" }), "cliente");
  assert.equal(historyKind({ role: "", summary: "Proposta conferida pelo chefe" }), "chefe");
  assert.equal(historyKind({ role: "", summary: "Envio retido pela rotina: sem browser." }), "retido");
  assert.equal(historyKind({ role: "", summary: "Aprovado pelo gestor sem edição." }), "decisao");
  assert.equal(historyKind({ role: "", summary: "Rotina loja 19/12 10:05: tudo pago." }), "rotina");
});

test("headline tira o prefixo da rotina e corta textos longos", () => {
  assert.deepEqual(headline("Rotina Loja 19/12 10:05: Encomenda paga. Proposta pronta."), { head: "Encomenda paga.", rest: true });
  assert.deepEqual(headline("Email 1580 (16/12): recebeu; pede tamanho M."), { head: "recebeu; pede tamanho M.", rest: false });
  const h = headline("a ".repeat(200), 20);
  assert.ok(h.head.endsWith("…") && h.rest);
});

import { pickLastCustomerEmail } from "@/lib/cs-card-format";

test("pickLastCustomerEmail usa a tradução dos campos quando a cronologia só tem o original", () => {
  const tl = [{ role: "cliente", emailOriginal: "Ciao, dove è il mio ordine?", emailPt: "" }];
  const r = pickLastCustomerEmail(tl, { original: "Ciao,  dove è il mio ordine?", pt: "Olá, onde está a minha encomenda?", newerSummary: "" });
  assert.deepEqual(r, { original: "Ciao, dove è il mio ordine?", pt: "Olá, onde está a minha encomenda?", newerSummary: "" });
});

test("pickLastCustomerEmail não mistura a tradução de outro email", () => {
  const tl = [{ role: "cliente", emailOriginal: "Nuovo messaggio diverso", emailPt: "" }];
  const r = pickLastCustomerEmail(tl, { original: "Messaggio vecchio", pt: "Mensagem antiga" });
  assert.deepEqual(r, { original: "Nuovo messaggio diverso", pt: "", newerSummary: "" });
});

test("pickLastCustomerEmail prefere a tradução da cronologia e ignora entradas quase vazias", () => {
  const tl = [
    { role: "cliente", emailOriginal: "Grazie", emailPt: "Obrigado" },
    { role: "cliente", emailOriginal: ".", emailPt: "" },
  ];
  assert.deepEqual(pickLastCustomerEmail(tl, { original: "", pt: "" }), { original: "Grazie", pt: "Obrigado", newerSummary: "" });
  assert.deepEqual(pickLastCustomerEmail([], { original: "Ciao a tutti", pt: "Olá a todos" }), { original: "Ciao a tutti", pt: "Olá a todos", newerSummary: "" });
});

test("pickLastCustomerEmail usa os campos quando o email mais recente da cronologia ficou sem texto", () => {
  const tl = [
    { role: "cliente", emailOriginal: "Messaggio vecchio", emailPt: "Mensagem antiga" },
    { role: "cliente", emailOriginal: "", emailPt: "" },
  ];
  assert.deepEqual(pickLastCustomerEmail(tl, { original: "Messaggio nuovo", pt: "Mensagem nova" }), { original: "Messaggio nuovo", pt: "Mensagem nova", newerSummary: "" });
});

import { threadEmails } from "@/lib/cs-card-format";

test("threadEmails junta o email do cliente guardado só nos dados do caso, na sua data", () => {
  const tl = [
    { n: 1, at: "2026-12-03T14:15:00Z", role: "", emailOriginal: "", emailPt: "" },
    { n: 2, at: "2026-12-16T16:03:00Z", role: "nos", emailOriginal: "Caro cliente", emailPt: "Caro cliente" },
  ];
  const r = threadEmails(tl, { original: "Vorrei sapere se è spedito", pt: "Queria saber se foi expedido", at: "2026-12-03T14:15:00Z" });
  assert.deepEqual(r.map((e) => [e.role, e.fromCase, e.summaryOnly]), [["cliente", true, false], ["nos", false, false]]);
});

test("threadEmails não duplica um email que já está na cronologia", () => {
  const tl = [{ n: 1, at: "2026-12-03T14:15:00Z", role: "cliente", emailOriginal: "Vorrei sapere se è spedito", emailPt: "" }];
  const r = threadEmails(tl, { original: "Vorrei sapere se è spedito", pt: "Queria saber se foi expedido", at: "2026-12-03T14:15:00Z" });
  assert.equal(r.length, 1);
});

test("threadEmails mostra os emails do cliente guardados só como resumo e preenche o último com o texto do caso", () => {
  const tl = [
    { n: 1, at: "2026-12-19T13:49:00Z", role: "cliente", summary: "Email 1 (13:49): pede cancelamento imediato.", emailOriginal: "", emailPt: "" },
    { n: 2, at: "2026-12-19T14:07:00Z", role: "", summary: "Rotina 19/12: encomenda paga.", emailOriginal: "", emailPt: "" },
    { n: 3, at: "2026-12-19T18:36:00Z", role: "nos", summary: "Resposta enviada.", emailOriginal: "Buongiorno", emailPt: "Bom dia" },
    { n: 4, at: "2026-12-20T13:41:00Z", role: "cliente", summary: "Email 2: insiste no cancelamento.", emailOriginal: "", emailPt: "" },
  ];
  const r = threadEmails(tl, { original: "Prendo atto della risposta", pt: "Tomo nota da resposta", at: "2026-12-20T13:41:00Z" });
  assert.deepEqual(
    r.map((e) => [e.role, e.summaryOnly, e.fromCase, e.pt]),
    [
      ["cliente", true, false, "Email 1 (13:49): pede cancelamento imediato."],
      ["nos", false, false, "Bom dia"],
      ["cliente", false, true, "Tomo nota da resposta"],
    ],
  );
});

test("threadEmails reconhece notas antigas sem papel que registam emails do cliente", () => {
  const tl = [
    { n: 1, at: null, role: "", summary: "Cliente (04/12 15:15 UTC): aceita a troca.", emailOriginal: "", emailPt: "" },
    { n: 2, at: null, role: "", summary: "1.º email (03/12): pergunta o estado.", emailOriginal: "", emailPt: "" },
    { n: 3, at: null, role: "", summary: "Proposta conferida pelo chefe", emailOriginal: "", emailPt: "" },
  ];
  const r = threadEmails(tl, { original: "", pt: "", at: null });
  assert.deepEqual(r.map((e) => [e.role, e.summaryOnly]), [["cliente", true], ["cliente", true]]);
});

// #1001 (20/12/2026): a rotina registou o email novo do cliente só como resumo e não atualizou os campos do caso,
// que ficaram com o email anterior. O email anterior não pode aparecer no lugar do novo.
const staleTimeline = [
  { n: 1, at: "2026-12-19T11:32:00Z", role: "cliente", summary: "Email 1626 (19/12 11:32): artigo não conforme.", emailOriginal: "", emailPt: "" },
  { n: 2, at: "2026-12-20T00:47:00Z", role: "nos", summary: "Resposta enviada.", emailOriginal: "Buongiorno", emailPt: "Bom dia" },
  { n: 3, at: "2026-12-20T10:52:00Z", role: "cliente", summary: "Email 1676 (20/12 10:52): aceita o reembolso de 10%.", emailOriginal: "", emailPt: "" },
];
const staleFields = { original: "Il prodotto non è conforme", pt: "O produto não está conforme" };

test("threadEmails põe o email dos campos na entrada da sua hora, não no email mais recente só resumido", () => {
  const r = threadEmails(staleTimeline, { ...staleFields, at: "2026-12-20T10:52:00Z", fieldsAt: "2026-12-19T11:32:00Z" });
  assert.deepEqual(
    r.map((e) => [e.role, e.summaryOnly, e.pt]),
    [
      ["cliente", false, "O produto não está conforme"],
      ["nos", false, "Bom dia"],
      ["cliente", true, "Email 1676 (20/12 10:52): aceita o reembolso de 10%."],
    ],
  );
});

test("threadEmails sem a hora dos campos continua a preencher o último email do cliente", () => {
  const r = threadEmails(staleTimeline, { ...staleFields, at: "2026-12-20T10:52:00Z" });
  assert.equal(r[2].pt, "O produto não está conforme");
});

test("pickLastCustomerEmail dá o resumo do email mais recente quando os campos são de um email anterior", () => {
  const r = pickLastCustomerEmail(staleTimeline, { ...staleFields, at: "2026-12-19T11:32:00Z" });
  assert.equal(r.newerSummary, "Email 1676 (20/12 10:52): aceita o reembolso de 10%.");
  assert.equal(r.pt, "O produto não está conforme");
});

test("pickLastCustomerEmail usa os campos quando são do email mais recente, mesmo registado uma hora depois", () => {
  const tl = [
    { n: 1, at: "2026-12-18T09:00:00Z", role: "cliente", summary: "Email (18/12): pergunta.", emailOriginal: "Domanda", emailPt: "Pergunta" },
    { n: 2, at: "2026-12-19T14:07:00Z", role: "cliente", summary: "Email 1640 (13:08): pergunta o custo.", emailOriginal: "", emailPt: "" },
  ];
  const r = pickLastCustomerEmail(tl, { original: "Quanto costa il reso?", pt: "Quanto custa a devolução?", at: "2026-12-19T13:08:00Z" });
  assert.deepEqual(r, { original: "Quanto costa il reso?", pt: "Quanto custa a devolução?", newerSummary: "" });
});
