import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  QUIET_HEARD_MS,
  WAIT_REPLY_MS,
  WAIT_TALK_MS,
  WAKES_PER_DAY,
  WAKE_COOLDOWN_MS,
  WAKE_URL,
  dueAsks,
  isAddressed,
  isHeard,
  isOverdue,
  nextWakeAt,
  replyProblem,
  shouldStay,
  wakeGate,
  type AskRow,
} from "@/lib/team-asks-core";
import { bridgeRequest } from "@/lib/whatsapp-bridge-core";
// @ts-expect-error módulo JavaScript da ponte (sem tipos)
import { linhaDaMensagem, mensagemApagada } from "../whatsapp-ponte/mensagem.mjs";

// 22/12/2026 10:00 em Lisboa (inverno = UTC).
const NOW = new Date("2026-12-22T10:00:00Z");
const ago = (ms: number) => new Date(NOW.getTime() - ms);
const MIN = 60_000;

describe("a mensagem é para o Chefe?", () => {
  const none = { awaitingPerson: false, lastReplyAt: null };
  const m = (text: string, extra = {}) => ({ fromMe: false, text, at: NOW, ...extra });
  it("menção, citação ou nome no início", () => {
    assert.equal(isAddressed(m("posso começar?", { toBot: true }), none), true);
    for (const t of ["Chefe, como está a #1001?", "olá chefe podes ver isto", "Bom dia, JEL!", "@Chefe JEL cria uma tarefa"]) assert.equal(isAddressed(m(t), none), true, t);
  });
  it("conversa entre pessoas não é para ele", () => {
    for (const t of ["Já viste a encomenda?", "Fala com o chefe amanhã", "chefes de equipa", "ok obrigada"]) assert.equal(isAddressed(m(t), none), false, t);
    assert.equal(isAddressed(m("Chefe, teste", { fromMe: true, toBot: true }), none), false);
  });
  it("continua a conversa: pergunta logo a seguir à resposta, ou resposta a uma pergunta dele", () => {
    assert.equal(isAddressed(m("E a outra?"), { awaitingPerson: false, lastReplyAt: ago(10 * MIN) }), true);
    assert.equal(isAddressed(m("Obrigada"), { awaitingPerson: false, lastReplyAt: ago(10 * MIN) }), false);
    assert.equal(isAddressed(m("E a outra?"), { awaitingPerson: false, lastReplyAt: ago(31 * MIN) }), false);
    assert.equal(isAddressed(m("A segunda"), { awaitingPerson: true, lastReplyAt: null }), true);
  });
});

describe("pessoas a quem o Chefe está sempre atento", () => {
  const h = (text: string, fromMe = false) => isHeard({ text, fromMe });
  it("qualquer mensagem conta, mesmo sem o chamar, incluindo uma imagem sem texto", () => {
    for (const t of ["Revê a mensagem anterior", "Segue o ponto 5", "Ok, então avança com a #1001", "Obrigada. E a #1002?", "Certo, mas falta uma imagem", "sim", "1", ""]) assert.equal(h(t), true, t);
  });
  it("um agradecimento ou uma saudação não gasta um aviso, nem as nossas mensagens", () => {
    for (const t of ["Obrigada!", "Ok, obrigada 🙏", "👍🏼", "Perfeito, muito obrigada", "Bom dia a todos"]) assert.equal(h(t), false, t);
    assert.equal(h("Segue o ponto 5", true), false);
  });
});

describe("avisar o Chefe", () => {
  const ask = (x: Partial<AskRow> = {}): AskRow => ({ status: "aberto", wakeAt: NOW, lastWakeAt: null, replyPending: false, ...x });
  const gate = (x = {}) => wakeGate({ lastHumanAt: ago(MIN), lastWakeAt: null, wakeDay: "2026-12-22", wakesToday: 0, ...x }, NOW);
  it("só com o grupo calado, com intervalo e até ao limite do dia", () => {
    assert.equal(gate(), "sim");
    assert.equal(gate({ lastHumanAt: ago(5000) }), "esperar");
    assert.equal(gate({ lastWakeAt: ago(WAKE_COOLDOWN_MS - 1) }), "esperar");
    assert.equal(gate({ wakesToday: WAKES_PER_DAY }), "limite");
    assert.equal(gate({ wakesToday: WAKES_PER_DAY, wakeDay: "2026-12-21" }), "sim");
    // Mensagens seguidas de quem não o chamou: espera mais, para dar um só aviso.
    assert.equal(gate({ lastHumanAt: ago(35_000), quietMs: QUIET_HEARD_MS }), "esperar");
    assert.equal(gate({ lastHumanAt: ago(35_000) }), "sim");
  });
  it("um pedido em avaliação volta a ser lembrado, mas só de dia; um novo conta a qualquer hora", () => {
    const night = new Date("2026-12-22T23:00:00Z");
    assert.equal(dueAsks([ask({ status: "a_avaliar", wakeAt: ago(1) })], NOW).length, 1);
    assert.equal(dueAsks([ask({ status: "a_avaliar", wakeAt: ago(1) })], night).length, 0);
    assert.equal(dueAsks([ask()], night).length, 1);
    assert.equal(dueAsks([ask({ replyPending: true }), ask({ wakeAt: null }), ask({ wakeAt: new Date(NOW.getTime() + 1) })], NOW).length, 0);
  });
  it("nunca deixa de lembrar o que está por responder, com intervalos maiores", () => {
    const gaps = [0, 1, 2, 9].map((n) => nextWakeAt("a_avaliar", n, NOW)!.getTime() - NOW.getTime());
    assert.deepEqual(gaps, [...gaps].sort((a, b) => a - b));
    assert.ok(nextWakeAt("aberto", 50, NOW) && nextWakeAt("espera_emanuel", 50, NOW));
    assert.equal(nextWakeAt("espera_pessoa", 0, NOW), null);
  });
  it("a ponte só fica ligada por quem espera a primeira resposta ou durante a conversa", () => {
    const s = { asks: [] as AskRow[], gate: "sim" as const, replyReady: false, lastReplySentAt: null as Date | null };
    assert.equal(shouldStay(s, NOW), false);
    assert.equal(shouldStay({ ...s, asks: [ask({ lastWakeAt: ago(WAIT_REPLY_MS - 1) })] }, NOW), true);
    assert.equal(shouldStay({ ...s, asks: [ask({ lastWakeAt: ago(WAIT_REPLY_MS + 1), wakeAt: null })] }, NOW), false);
    assert.equal(shouldStay({ ...s, asks: [ask({ status: "a_avaliar", lastWakeAt: ago(1) })] }, NOW), false);
    assert.equal(shouldStay({ ...s, gate: "esperar", asks: [ask()] }, NOW), true);
    assert.equal(shouldStay({ ...s, gate: "limite", asks: [ask()] }, NOW), false);
    assert.equal(shouldStay({ ...s, lastReplySentAt: ago(WAIT_TALK_MS - 1) }, NOW), true);
  });
  it("pedido há tempo demais", () => {
    assert.equal(isOverdue({ status: "aberto", since: ago(61 * MIN) }, NOW), true);
    assert.equal(isOverdue({ status: "a_avaliar", since: ago(61 * MIN) }, NOW), false);
    assert.equal(isOverdue({ status: "a_avaliar", since: ago(25 * 60 * MIN) }, NOW), true);
  });
  it("o aviso só vai para o endereço da tarefa", () => {
    assert.ok(WAKE_URL.test("https://api.anthropic.com/v1/claude_code/routines/trig_01AbC/fire"));
    for (const u of ["https://api.anthropic.com.evil.test/v1/claude_code/routines/trig_1/fire", "http://api.anthropic.com/v1/claude_code/routines/trig_1/fire", "https://api.anthropic.com/v1/claude_code/routines/trig_1/fire?x=1"])
      assert.equal(WAKE_URL.test(u), false, u);
  });
});

describe("texto da resposta", () => {
  it("ao dizer que se vai ver, não promete hora", () => {
    assert.equal(replyProblem("a_avaliar", "Vou confirmar com a Supply Chain e digo-lhe assim que souber."), null);
    for (const t of ["Digo-lhe em 10 minutos.", "Respondo amanhã", "Até às 15h tem resposta", "Vou ver e digo em breve"]) assert.ok(replyProblem("a_avaliar", t), t);
    assert.equal(replyProblem("resposta", "A #1001 chega amanhã."), null);
  });
  it("uma pergunta pergunta, e não saem contactos de clientes", () => {
    assert.ok(replyProblem("pergunta", "Diga-me a encomenda."));
    assert.equal(replyProblem("pergunta", "É a #1001 ou a #1002?"), null);
    assert.ok(replyProblem("resposta", "O email é cliente@example.com"));
    assert.ok(replyProblem("resposta", "Ligar para +39 333 000 0000"));
    assert.equal(replyProblem("resposta", "O reembolso da #1001 está certo: 45,90 € a 12/12/2026."), null);
  });
});

describe("ponte: mensagens dirigidas ao número da JEL", () => {
  const eu = ["351900000000:12@s.whatsapp.net", "555@lid"];
  const msg = (contextInfo: object) => ({
    key: { remoteJid: "1@g.us", id: "A", participant: "777@lid", participantAlt: "351911111111@s.whatsapp.net" },
    message: { extendedTextMessage: { text: "olá", contextInfo } },
    messageTimestamp: 1_800_000_000,
  });
  it("menção ou citação, pelo número ou pelo lid", () => {
    assert.equal(linhaDaMensagem(msg({ mentionedJid: ["555@lid"] }), eu).aoChefe, true);
    assert.equal(linhaDaMensagem(msg({ stanzaId: "Z", participant: "351900000000@s.whatsapp.net" }), eu).aoChefe, true);
    assert.equal(linhaDaMensagem(msg({ mentionedJid: ["888@lid"] }), eu).aoChefe, undefined);
    assert.equal(linhaDaMensagem(msg({ mentionedJid: ["555@lid"] })).aoChefe, undefined);
    assert.equal(linhaDaMensagem(msg({}), eu).participante, "777@lid");
  });
  it("mensagem apagada para todos; uma edição não conta", () => {
    const del = (type?: number) => mensagemApagada({ key: { remoteJid: "1@g.us", id: "B" }, message: { protocolMessage: { key: { id: "A" }, type } } });
    assert.deepEqual(del(0), { chatJid: "1@g.us", msgId: "A" });
    assert.equal(del(14), null);
    assert.equal(mensagemApagada(msg({})), null);
  });
  it("a app aceita uma ponte antiga, sem as mensagens apagadas", () => {
    const p = bridgeRequest.parse({ acao: "guardar", mensagens: [], grupos: [] });
    assert.deepEqual(p.acao === "guardar" && p.apagadas, []);
    assert.equal(bridgeRequest.safeParse({ acao: "conversa" }).success, true);
  });
});
