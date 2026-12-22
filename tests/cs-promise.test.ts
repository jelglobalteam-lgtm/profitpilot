import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { openPromise, promiseQuery, promisesNews, type PromiseCase } from "../src/lib/cs-promise.ts";
import { pendingDecisions } from "../src/lib/cs-pending-items.ts";

const SENT = new Date("2026-12-18T10:00:00Z");
const at = (hours: number) => new Date(SENT.getTime() + hours * 3_600_000);
const nos = (emailOriginal: string, when = SENT) => ({ at: when, role: "nos", summary: "Resposta aprovada enviada", emailOriginal });
const PROMISE = "Stiamo seguendo la spedizione e la ricontatteremo non appena ci saranno novità.";
const make = (over: Partial<PromiseCase> = {}): PromiseCase => ({
  status: "a_aguardar_cliente",
  decision: "aprovado",
  proposedReply: PROMISE,
  timeline: [nos(PROMISE)],
  ...over,
});

describe("promisesNews", () => {
  it("reconhece a promessa em qualquer idioma", () => {
    for (const s of [
      PROMISE,
      "la aggiorneremo\nappena possibile",
      "Le scriveremo noi con l'esito",
      "Wir melden uns, sobald es Neuigkeiten gibt",
      "Zodra er nieuws is, nemen wij contact met u op",
      "We will contact you as soon as we have news",
    ])
      assert.ok(promisesNews(s), s);
  });
  it("um email sem promessa não abre nada", () => {
    for (const s of ["Restiamo a sua disposizione.", "La consegna è prevista entro 7-15 giorni lavorativi.", "Il pacco è stato consegnato.", "We remain at your disposal."])
      assert.equal(promisesNews(s), false, s);
  });
});

describe("openPromise", () => {
  it("tem 48 h, depois vence e, mais 24 h sem resposta preparada, aparece ao Emanuel", () => {
    assert.equal(openPromise(make(), at(47))!.state, "em_dia");
    assert.equal(openPromise(make(), at(49))!.state, "vencida");
    assert.equal(openPromise(make(), at(73))!.state, "escalada");
    assert.equal(openPromise(make({ status: "resolvido" }), at(73))!.state, "escalada", "arquivar o caso não cumpre a promessa");
  });
  it("com resposta preparada não se escala, mas continua em aberto", () => {
    const p = openPromise(make({ status: "para_aprovar", decision: null }), at(100))!;
    assert.deepEqual([p.state, p.prepared], ["vencida", true]);
    assert.equal(openPromise(make({ status: "para_aprovar", decision: null, proposedReply: "[Sem resposta proposta: ler]" }), at(100))!.state, "escalada");
    assert.equal(openPromise(make({ status: "para_aprovar", decision: "rejeitado" }), at(100))!.state, "escalada");
  });
  it("só a fecha um novo email nosso ou a entrega; o email do cliente ou uma nota não", () => {
    const later = (e: object) => make({ timeline: [nos(PROMISE), { at: at(20), summary: "", ...e }] });
    assert.equal(openPromise(later({ role: "nos", emailOriginal: "Il pacco è in consegna oggi." }), at(100)), null);
    assert.ok(openPromise(later({ role: "cliente", emailOriginal: "Novità?" }), at(100)));
    assert.ok(openPromise(later({ summary: "Rotina: seguimento fechado, sem email." }), at(100)));
    assert.equal(openPromise(make({ promiseClosed: { at: at(30) } }), at(100)), null);
    assert.ok(openPromise(make({ promiseClosed: { at: at(-5) } }), at(100)), "um fecho antigo não conta para a promessa nova");
  });
  it("um novo email que volta a prometer recomeça o prazo", () => {
    assert.equal(openPromise(make({ timeline: [nos(PROMISE), nos(PROMISE, at(40))] }), at(80))!.state, "em_dia");
  });
  it("«não responder» fecha", () => assert.equal(openPromise(make({ decision: "nao_responder" }), at(100)), null));
});

it("o filtro do MongoDB apanha o mesmo texto, também com mudança de linha", () => {
  const f = promiseQuery(SENT).timeline.$elemMatch.emailOriginal;
  assert.match("la\naggiorneremo", new RegExp(f.$regex, f.$options));
});

it("o quadro «Para decidir» mostra os clientes à espera de notícias", () => {
  const base = { cases: [], miaDrafts: [], outbox: [], counterOffers: [], invoiceMessages: [] };
  const { items } = pendingDecisions({ ...base, lateNews: [{ ref: "#9001", text: "Rossi", at: SENT.toISOString() }] });
  assert.equal(items[0].label, "cliente à espera de notícias nossas");
});

describe("frases que não são promessa de notícias", () => {
  it("não conta o que depende do cliente ou de uma devolução", () => {
    for (const t of [
      "Appena ricevute le fotografie, le scriveremo come procedere.",
      "Le scriveremo non appena il pacco sarà stato ricevuto.",
      "Le scriveremo se ci saranno novità importanti.",
    ])
      assert.equal(promisesNews(t), false, t);
  });
  it("conta a promessa que vem a seguir a uma dessas frases", () => {
    assert.equal(
      promisesNews("Appena ricevute le fotografie, le scriveremo come procedere. La ricontatteremo appena avremo novità."),
      true,
    );
    assert.equal(promisesNews("La aggiorneremo appena ricevuto un riscontro dal corriere."), true);
  });
});
