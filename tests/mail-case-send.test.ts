import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simpleParser } from "mailparser";
import { buildRaw, smtpTarget } from "../src/lib/mail/case-mail.ts";
import {
  caseBlocker,
  compose,
  messageIdFor,
  replyBase,
  replySubject,
  sendCaseReply,
  senderOf,
  storesOfMailbox,
  threadBlocker,
  newSubject,
  type Composed,
  type SendCase,
  type SendDeps,
  type SmtpResult,
  type Thread,
} from "../src/lib/mail/case-send-core.ts";

const NOW = new Date("2026-12-18T14:00:00Z");
const DECIDED = new Date("2026-12-18T10:00:00Z");
const REPLY =
  "Gentile Franco,\n\nla ringraziamo per il suo messaggio. Può seguire il pacco qui: https://riva-sylt.it/apps/parcelpanel.\n\nCordiali saluti,\nServizio Clienti RivaSylt";

function makeCase(over: Partial<SendCase> = {}): SendCase {
  return {
    id: "6b23ccdef7f0708bc8c15889",
    store: "rivasylt-it",
    status: "para_aprovar",
    decision: "aprovado",
    decidedAt: DECIDED,
    deletedAt: null,
    customerName: "Franco",
    customerEmail: "franco@example.com",
    language: "IT",
    orderNumber: "#1010",
    templateLabel: "Rastreio",
    proposedReply: REPLY,
    proposedReplyPt: "Caro Franco, ...",
    timeline: [{ n: 1, at: new Date("2026-12-18T08:00:00Z"), summary: "1.º email", role: "cliente" }],
    openedAt: new Date("2026-12-18T08:00:00Z"),
    lastCustomerEmailAt: null,
    compensationStatus: null,
    replySealOk: true,
    cancelSecondDueAt: null,
    addressAdjusted: null,
    attachments: [],
    sendState: null,
    ...over,
  };
}

function makeThread(over: Partial<Thread> = {}): Thread {
  return {
    received: [
      {
        folder: "INBOX.Por aprovar",
        uid: 7,
        date: new Date("2026-12-18T08:01:00Z"),
        messageId: "<a1@gmail.com>",
        references: ["<a0@gmail.com>"],
        subject: "Sollecito",
        text: "Dov'è il mio ordine?",
      },
    ],
    sent: [],
    ...over,
  };
}

type Log = { sends: number; finished: string[]; released: string[]; tidied: number; state: SendCase["sendState"] };

function makeDeps(
  c: SendCase | null,
  opts: {
    thread?: Thread;
    smtp?: SmtpResult;
    inSent?: boolean;
    dispute?: boolean;
    reserve?: boolean;
    orderEmail?: string | null;
    mails?: Composed[];
    miaOpen?: boolean;
  } = {},
): { deps: SendDeps; log: Log } {
  const log: Log = { sends: 0, finished: [], released: [], tidied: 0, state: c?.sendState ?? null };
  const deps: SendDeps = {
    loadCase: async () => (c ? { ...c, sendState: log.state } : null),
    readThread: async () => opts.thread ?? makeThread(),
    sentByMessageId: async () => opts.inSent ?? false,
    readOrder: async () => ({ openDispute: opts.dispute ?? false, email: opts.orderEmail ?? null }),
    reserve: async (_c, messageId, now) => {
      if (opts.reserve === false) return false;
      log.state = { stage: "a_enviar", messageId, at: now };
      return true;
    },
    release: async (_id, messageId, error, now) => {
      log.released.push(error);
      log.state = { stage: "falhou", messageId, at: now, error };
    },
    send: async (mail) => {
      log.sends++;
      opts.mails?.push(mail);
      return opts.smtp ?? { ok: true };
    },
    finish: async (_c, messageId, after, _s, now) => {
      log.finished.push(after);
      log.state = { stage: "enviado", messageId, at: now };
    },
    hasOpenMiaRequest: async () => opts.miaOpen ?? false,
    tidy: async () => {
      log.tidied++;
      return [];
    },
  };
  return { deps, log };
}

describe("caseBlocker", () => {
  const why = (over: Partial<SendCase>, checked: string[] = []) => caseBlocker(makeCase(over), NOW, new Set(checked));

  it("deixa passar uma resposta aprovada e completa", () => {
    assert.equal(why({}), null);
    assert.equal(why({ decision: "aprovado_com_edicao", status: "reembolso", compensationStatus: "executada" }), null);
  });
  it("nunca envia sem aprovação, nem um caso já tratado, nem da Alma Vicentina", () => {
    for (const decision of [null, "rejeitado", "escalado", "nao_responder"]) assert.match(why({ decision })!, /aprovação/);
    assert.match(why({ status: "a_aguardar_cliente" })!, /já foi enviada/);
    assert.match(why({ deletedAt: NOW })!, /apagado/);
    assert.match(why({ store: "alma-vicentina" })!, /não envia/);
  });
  it("retém até a compensação confirmada estar executada", () => {
    for (const s of ["confirmada", "em_execucao", "falhada"]) {
      assert.match(why({ compensationStatus: s })!, /compensação/);
    }
  });
  it("com uma devolução por fazer, só sai o email que ele aprovou para sair já, diga o texto o que disser", () => {
    for (const text of [
      "Le proponiamo, a sua scelta, un rimborso parziale del 10% oppure un credito del 50%.",
      "Abbiamo effettuato il rimborso parziale del 10%.",
      "Riceverà 12,40 € sulla sua carta entro 5 giorni lavorativi.",
    ]) {
      const proposedReply = REPLY.replace(/\n/, `\n${text}\n`);
      for (const compensationStatus of ["proposta", "falhada"]) {
        for (const promiseAuthorized of [false, true]) assert.match(why({ compensationStatus, proposedReply, promiseAuthorized })!, /só sai depois de executada/);
        assert.equal(why({ compensationStatus, proposedReply, waitsMoney: false }), null);
      }
      // A marca não passa à frente de uma devolução já confirmada ou a meio.
      for (const compensationStatus of ["confirmada", "em_execucao"]) assert.match(why({ compensationStatus, proposedReply })!, /compensação/);
      assert.equal(why({ compensationStatus: "executada", proposedReply }), null);
    }
    assert.match(why({ compensationStatus: null, waitsMoney: true })!, /já não está no caso/);
  });
  it("no envio sem aprovação, só sai uma proposta que não fala do dinheiro como dado", () => {
    const paid = REPLY.replace(/\n/, "\nAbbiamo effettuato il rimborso parziale del 10%.\n");
    assert.equal(why({ auto: true, compensationStatus: "proposta" }), null);
    assert.match(why({ auto: true, compensationStatus: "proposta", proposedReply: paid })!, /compensação/);
    assert.match(why({ auto: true, compensationStatus: "falhada", waitsMoney: false })!, /compensação/);
  });
  it("sem o selo da app, a aprovação não vale; o envio dos templates sem aprovação não o usa", () => {
    for (const replySealOk of [undefined, false]) {
      assert.match(why({ replySealOk })!, /não foi feita na app/);
      assert.equal(why({ replySealOk, auto: true }), null);
    }
  });
  it("retém a promessa de um reenvio ou de um gasto nosso sem o máximo autorizado pelo Emanuel", () => {
    const promise = (text: string) => makeCase().proposedReply.replace(/\n/, `\n${text}\n`);
    const proposedReply = promise("Provvediamo a una nuova spedizione, senza costi per lei.");
    assert.match(why({ proposedReply })!, /máximo autorizado/);
    assert.equal(why({ proposedReply, promiseAuthorized: true }), null);
    const refund = promise("Procederemo con il rimborso parziale del 10%.");
    // Sem compensação no caso não há botão que o pague: continua a precisar do valor autorizado.
    assert.match(why({ proposedReply: refund })!, /máximo autorizado/);
    assert.equal(why({ proposedReply: refund, compensationStatus: "executada" }), null);
  });
  it("retém marcadores, avisos da rotina e textos cortados", () => {
    assert.match(why({ proposedReply: REPLY.replace("Franco", "[TABELLA DELLE MISURE]") })!, /marcador/);
    assert.match(why({ proposedReply: `NÃO APROVAR\n${REPLY}` })!, /aviso/);
    assert.match(why({ proposedReply: "[Sem resposta proposta] ver email" })!, /aviso/);
    assert.match(why({ proposedReply: "Gentile Franco,\n\nla ringraziamo per il suo mess" })!, /assinatura/);
  });
  it("retém quando o texto promete um anexo que não existe", () => {
    const body = REPLY.replace("Può seguire", "La fotografia è in allegato. Può seguire");
    assert.match(why({ proposedReply: body })!, /anexo/);
    assert.equal(why({ proposedReply: body }, ["anexo"]), null);
    assert.match(why({ proposedReply: body, attachments: [{ name: "casaco.jpg" }] })!, /não está guardado/);
    assert.equal(why({ proposedReply: body, attachments: [{ name: "casaco.jpg", imageId: "x" }] }), null);
  });
  it("pede a leitura do Shopify com mais de 48 h ou com data de expedição", () => {
    const old = new Date("2026-12-15T10:00:00Z");
    assert.match(why({ decidedAt: old })!, /Shopify/);
    assert.equal(why({ decidedAt: old }, ["shopify"]), null);
    const dated = REPLY.replace("Può", "L'ordine è stato spedito il 12 dicembre. Può");
    assert.match(why({ proposedReply: dated })!, /expedida/);
  });
  it("retém se a última rejeição não tem proposta nova", () => {
    const base = makeCase().timeline;
    const rejected = { n: 2, at: DECIDED, summary: "Rejeitado: muda o tom" };
    assert.match(why({ timeline: [...base, rejected] })!, /rejeição/);
    assert.equal(why({ timeline: [...base, rejected, { n: 3, at: DECIDED, summary: "Nova proposta segundo a nota" }] }), null);
  });
  describe("aprovação depois de uma rejeição (19/12/2026)", () => {
    const at = (hm: string) => new Date(`2026-12-18T${hm}:00Z`);
    const first = { n: 1, at: at("08:00"), summary: "1.º email", role: "cliente" };
    const rejected = { n: 2, at: at("09:45"), summary: "Rejeitado pela tarefa de envios: falta confirmar um dado." };

    it("liberta quando a rotina mantém o texto e o Emanuel aprova depois", () => {
      const kept = { n: 3, at: at("10:09"), summary: "Rotina 10:05: texto mantido; a dúvida fica para o Emanuel. Para aprovar." };
      assert.equal(why({ decidedAt: at("10:15"), timeline: [first, rejected, kept] }), null);
    });
    it("liberta quando a rotina corrige o texto sem escrever «proposta» e o Emanuel aprova depois", () => {
      const fixed = { n: 3, at: at("10:09"), summary: "Rotina 10:05: tirada a frase em causa. Resto igual. Para aprovar." };
      const held = { n: 4, at: at("10:39"), summary: "Envio retido (nuvem): aprovação mantida." };
      assert.equal(why({ decidedAt: at("10:33"), timeline: [first, rejected, fixed, held] }), null);
    });
    it("liberta quando o Emanuel aprova depois da rejeição sem nenhuma entrada nova", () => {
      assert.equal(why({ decidedAt: at("10:15"), timeline: [first, rejected] }), null);
    });
    it("retém quando a aprovação é anterior ou igual à rejeição", () => {
      assert.match(why({ decidedAt: at("09:00"), timeline: [first, rejected] })!, /rejeição/);
      assert.match(why({ decidedAt: at("09:45"), timeline: [first, rejected] })!, /rejeição/);
    });
    it("retém quando a rejeição não tem data", () => {
      assert.match(why({ decidedAt: at("10:15"), timeline: [first, { ...rejected, at: null }] })!, /rejeição/);
    });
    it("retém quando há proposta para aprovar escrita depois da aprovação", () => {
      const later = { n: 3, at: at("10:30"), summary: "Rotina 10:30: texto ajustado ao email novo. Para aprovar." };
      assert.match(why({ decidedAt: at("10:15"), timeline: [first, rejected, later] })!, /mais recente/);
      const undated = { ...later, at: null };
      assert.match(why({ decidedAt: at("10:15"), timeline: [first, rejected, undated] })!, /mais recente/);
    });
    it("retém quando há outra rejeição depois da aprovação", () => {
      const again = { n: 4, at: at("10:30"), summary: "Rejeitado: ainda falta confirmar." };
      const kept = { n: 3, at: at("10:09"), summary: "Texto mantido. Para aprovar." };
      assert.match(why({ decidedAt: at("10:15"), timeline: [first, rejected, kept, again] })!, /rejeição/);
    });
  });
  it("respeita a hora mínima da segunda resposta de cancelamento", () => {
    assert.match(why({ cancelSecondDueAt: new Date("2026-12-18T18:00:00Z") })!, /hora mínima/);
    assert.equal(why({ cancelSecondDueAt: new Date("2026-12-18T12:00:00Z") }), null);
  });
  it("não volta a enviar a mesma aprovação, mas aceita uma aprovação posterior", () => {
    const sent = (at: string) => ({ stage: "enviado" as const, messageId: "<x>", at: new Date(at) });
    assert.match(why({ sendState: sent("2026-12-18T11:00:00Z") })!, /já foi enviada/);
    assert.equal(why({ sendState: sent("2026-12-17T11:00:00Z") }), null);
  });
});

describe("threadBlocker", () => {
  const c = makeCase();
  const none = new Set<string>();
  it("sem email do cliente na caixa já não retém (sai email novo), mas continua a ver Enviados", () => {
    assert.equal(threadBlocker(c, makeThread({ received: [] }), none), null);
    const same = [{ date: new Date("2026-12-16T09:00:00Z"), messageId: "<s>", text: REPLY }];
    assert.match(threadBlocker(c, makeThread({ received: [], sent: same }), none)!, /já saiu/);
    const other = [{ date: new Date("2026-12-18T11:00:00Z"), messageId: "<s>", text: "Altro testo" }];
    assert.match(threadBlocker(c, makeThread({ received: [], sent: other }), none)!, /outro email/);
  });
  it("retém se o cliente escreveu depois da aprovação, mesmo com confirmações", () => {
    const t = makeThread();
    t.received.push({ ...t.received[0], uid: 8, date: new Date("2026-12-18T12:00:00Z") });
    assert.match(threadBlocker(c, t, new Set(["emails", "enviados"]))!, /depois da aprovação/);
  });
  it("retém se há um email anterior à aprovação que o caso não conhece", () => {
    const t = makeThread();
    t.received.push({ ...t.received[0], uid: 8, date: new Date("2026-12-18T09:30:00Z") });
    assert.match(threadBlocker(c, t, none)!, /não está no caso/);
    assert.equal(threadBlocker(c, t, new Set(["emails"])), null);
  });
  it("reconhece o mesmo texto já enviado, apesar de espaços e aspas diferentes", () => {
    const sent = [{ date: new Date("2026-12-16T09:00:00Z"), messageId: "<s>", text: REPLY.replace(/\n\n/g, "\n \n\n") }];
    assert.match(threadBlocker(c, makeThread({ sent }), new Set(["enviados"]))!, /já saiu/);
  });
  it("outro email nosso depois da aprovação pede confirmação", () => {
    const sent = [{ date: new Date("2026-12-18T11:00:00Z"), messageId: "<s>", text: "Altro testo" }];
    assert.match(threadBlocker(c, makeThread({ sent }), none)!, /outro email/);
    assert.equal(threadBlocker(c, makeThread({ sent }), new Set(["enviados"])), null);
  });
});

describe("compose", () => {
  it("responde no fio, ao cliente do caso e com o nome da loja", () => {
    const m = compose(makeCase(), makeThread().received[0]);
    assert.deepEqual(m.from, { name: "RivaSylt", address: "info@rivasylt.it" });
    assert.equal(m.to, "franco@example.com");
    assert.equal(m.subject, "Re: Sollecito");
    assert.equal(m.inReplyTo, "<a1@gmail.com>");
    assert.deepEqual(m.references, ["<a0@gmail.com>", "<a1@gmail.com>"]);
    assert.ok(m.text.startsWith(REPLY));
    assert.match(m.text, /Franco ha scritto:\n> Dov'è il mio ordine\?/);
    assert.match(m.html, /<a href="https:\/\/riva-sylt\.it\/apps\/parcelpanel">/);
  });
  it("não deixa passar HTML do cliente", () => {
    const t = { ...makeThread().received[0], text: '<img src=x onerror="a()">' };
    assert.ok(!compose(makeCase(), t).html.includes("<img"));
  });
  it("não repete o Re: e trata assunto vazio", () => {
    assert.equal(replySubject("RE: CANCELLED", "x"), "RE: CANCELLED");
    assert.equal(replySubject("R: Reso", "x"), "R: Reso");
    assert.equal(replySubject("AW: Bestellung", "x"), "AW: Bestellung");
    assert.equal(replySubject("  ", "Marlow & Co"), "Re: Marlow & Co");
  });
  it("gera um email válido, com o mesmo Message-ID para a mesma aprovação", async () => {
    const c = makeCase();
    const m = compose(c, makeThread().received[0]);
    assert.equal(m.messageId, messageIdFor(c));
    const raw = await buildRaw(m, [{ filename: "casaco.jpg", content: Buffer.from("abc"), contentType: "image/jpeg" }], NOW);
    const p = await simpleParser(raw);
    assert.equal(p.messageId, m.messageId);
    assert.equal(p.inReplyTo, "<a1@gmail.com>");
    assert.equal(p.subject, "Re: Sollecito");
    assert.ok(p.text!.includes("Può seguire il pacco"));
    assert.equal(p.attachments[0].filename, "casaco.jpg");
    assert.ok(!/(^|[^\r])\n/.test(raw.toString("latin1")), "linhas terminadas em CRLF");
  });
});

describe("replyBase (ficheiro 09, responder no mesmo fio)", () => {
  const ours = (over: Partial<Thread["sent"][number]> = {}) => ({
    date: new Date("2026-12-18T09:00:00Z"),
    messageId: "<cs-1@rivasylt.it>",
    text: "Gentile Franco, stiamo verificando e le scriveremo appena possibile.",
    subject: "Re: Sollecito",
    references: ["<a0@gmail.com>", "<a1@gmail.com>"],
    ...over,
  });

  it("o cliente escreveu por último: responde ao email do cliente", () => {
    const t = makeThread({ sent: [ours({ date: new Date("2026-12-17T09:00:00Z") })] });
    const b = replyBase(t);
    assert.equal(b.ours, undefined);
    assert.equal(b.messageId, "<a1@gmail.com>");
  });

  it("nós escrevemos por último e o cliente não respondeu: responde em cima do nosso email", () => {
    const b = replyBase(makeThread({ sent: [ours()] }));
    assert.equal(b.ours, true);
    const m = compose(makeCase(), b);
    assert.equal(m.inReplyTo, "<cs-1@rivasylt.it>");
    assert.deepEqual(m.references, ["<a0@gmail.com>", "<a1@gmail.com>", "<cs-1@rivasylt.it>"]);
    assert.equal(m.subject, "Re: Sollecito");
    assert.match(m.text, /RivaSylt ha scritto:\n> Gentile Franco, stiamo verificando/);
    assert.ok(!m.text.includes("Dov'è il mio ordine"), "não cita o email antigo do cliente");
  });

  it("com vários emails nossos, usa o mais recente", () => {
    const t = makeThread({
      sent: [ours({ messageId: "<cs-1@rivasylt.it>" }), ours({ messageId: "<cs-2@rivasylt.it>", date: new Date("2026-12-18T09:30:00Z") })],
    });
    assert.equal(replyBase(t).messageId, "<cs-2@rivasylt.it>");
  });

  it("o cliente respondeu depois do nosso email: volta a responder ao cliente", () => {
    const t = makeThread({ sent: [ours({ date: new Date("2026-12-18T07:00:00Z") })] });
    assert.equal(replyBase(t).messageId, "<a1@gmail.com>");
  });

  it("reconhece o nosso email pelo assunto quando não tem References", () => {
    const b = replyBase(makeThread({ sent: [ours({ references: [], subject: "R: Sollecito" })] }));
    assert.equal(b.ours, true);
  });

  it("ignora um email nosso de outra conversa", () => {
    const b = replyBase(makeThread({ sent: [ours({ references: [], subject: "Il tuo ordine #2000" })] }));
    assert.equal(b.ours, undefined);
    assert.equal(b.messageId, "<a1@gmail.com>");
  });

  it("a pré-visualização diz em cima de que email sai", async () => {
    const { deps } = makeDeps(makeCase(), { thread: makeThread({ sent: [ours()] }) });
    const r = await sendCaseReply(deps, { caseId: "x", now: NOW, checked: ["enviados"] });
    assert.match(r.message, /Em resposta ao nosso último email/);
  });
});

describe("cliente que nunca escreveu para a caixa (20/12/2026)", () => {
  const empty = () => makeThread({ received: [] });

  it("assunto do email novo na língua do caso, com a encomenda e a loja", () => {
    assert.equal(newSubject(makeCase()), "Il suo ordine #1010 | RivaSylt");
    assert.equal(newSubject(makeCase({ language: "DE", store: "rivasylt-de" })), "Ihre Bestellung #1010 | RivaSylt");
    assert.equal(newSubject(makeCase({ language: "NL", store: "monique-amsterdam" })), "Uw bestelling #1010 | Monique Amsterdam");
    assert.equal(newSubject(makeCase({ language: "", store: "marlow-and-co" })), "Your order #1010 | Marlow & Co");
    assert.equal(newSubject(makeCase({ orderNumber: "" })), "RivaSylt");
  });

  it("compõe um email novo, sem fio nem citação", async () => {
    const m = compose(makeCase(), null);
    assert.equal(m.to, "franco@example.com");
    assert.equal(m.subject, "Il suo ordine #1010 | RivaSylt");
    assert.equal(m.inReplyTo, "");
    assert.deepEqual(m.references, []);
    assert.equal(m.text, REPLY);
    assert.ok(!m.html.includes("blockquote"));
    const p = await simpleParser(await buildRaw(m, [], NOW));
    assert.equal(p.inReplyTo, undefined);
    assert.equal(p.references, undefined);
    assert.equal(p.subject, "Il suo ordine #1010 | RivaSylt");
  });

  it("sem email nosso anterior, replyBase devolve null; com um, segue em cima dele", () => {
    assert.equal(replyBase(empty()), null);
    const sent = [
      { date: new Date("2026-12-17T09:00:00Z"), messageId: "<n1@rivasylt.it>", text: "Primo", subject: "Il suo ordine #1010 | RivaSylt" },
      { date: new Date("2026-12-17T10:00:00Z"), messageId: "<n2@rivasylt.it>", text: "Secondo", subject: "Re: Il suo ordine #1010 | RivaSylt", references: ["<n1@rivasylt.it>"] },
    ];
    const b = replyBase(makeThread({ received: [], sent }))!;
    assert.equal(b.ours, true);
    assert.equal(b.messageId, "<n2@rivasylt.it>");
    const m = compose(makeCase(), b);
    assert.equal(m.subject, "Re: Il suo ordine #1010 | RivaSylt");
    assert.deepEqual(m.references, ["<n1@rivasylt.it>", "<n2@rivasylt.it>"]);
  });

  it("envia para o email da encomenda no Shopify, sem confirmação extra", async () => {
    const mails: Composed[] = [];
    const { deps, log } = makeDeps(makeCase(), { thread: empty(), orderEmail: "Franco@Example.com", mails });
    const preview = await sendCaseReply(deps, { caseId: "x", now: NOW });
    assert.match(preview.message, /Email novo, sem fio/);
    const r = await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW });
    assert.equal(r.sent, true);
    assert.equal(log.sends, 1);
    assert.equal(mails[0].inReplyTo, "");
    assert.equal(mails[0].to, "franco@example.com");
  });

  it("endereço diferente do da encomenda, sem encomenda ou sem leitura do Shopify: retém até checked «endereco»", async () => {
    for (const [over, orderEmail, why] of [
      [{}, "outro@example.com", /outro email \(outro@example\.com\)/],
      [{ orderNumber: "" }, null, /não tem encomenda/],
      [{}, null, /não foi possível ler/],
    ] as const) {
      const { deps, log } = makeDeps(makeCase(over), { thread: empty(), orderEmail });
      const held = await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW });
      assert.match(held.message, /RETIDO .*nunca escreveu para esta caixa/);
      assert.match(held.message, why);
      assert.equal(log.sends, 0);
      const r = await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW, checked: ["endereco"] });
      assert.equal(r.sent, true);
    }
  });

  it("as outras verificações continuam: sem aprovação, disputa e texto já enviado retêm", async () => {
    const a = makeDeps(makeCase({ decision: null }), { thread: empty(), orderEmail: "franco@example.com" });
    assert.match((await sendCaseReply(a.deps, { caseId: "x", confirm: true, now: NOW })).message, /aprovação/);
    const b = makeDeps(makeCase(), { thread: empty(), orderEmail: "franco@example.com", dispute: true });
    assert.match((await sendCaseReply(b.deps, { caseId: "x", confirm: true, now: NOW })).message, /disputa/);
    const sent = [{ date: new Date("2026-12-16T09:00:00Z"), messageId: "<s>", text: REPLY }];
    const c = makeDeps(makeCase(), { thread: makeThread({ received: [], sent }), orderEmail: "franco@example.com" });
    assert.match((await sendCaseReply(c.deps, { caseId: "x", confirm: true, now: NOW, checked: ["endereco"] })).message, /já saiu/);
    assert.equal(a.log.sends + b.log.sends + c.log.sends, 0);
  });

  it("um cliente que já escreveu não precisa de checked «endereco», mesmo com outro email na encomenda", async () => {
    const { deps } = makeDeps(makeCase(), { orderEmail: "outro@example.com" });
    assert.equal((await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW })).sent, true);
  });
});

describe("sendCaseReply", () => {
  it("sem confirm só mostra", async () => {
    const { deps, log } = makeDeps(makeCase());
    const r = await sendCaseReply(deps, { caseId: "x", now: NOW });
    assert.equal(r.preview, true);
    assert.match(r.message, /nada enviado/);
    assert.equal(log.sends, 0);
    assert.equal(log.state, null);
  });
  it("envia uma vez, regista e arruma", async () => {
    const { deps, log } = makeDeps(makeCase());
    const r = await sendCaseReply(deps, { caseId: "x", after: "respondido", confirm: true, now: NOW });
    assert.equal(r.sent, true);
    assert.deepEqual([log.sends, log.finished, log.tidied], [1, ["respondido"], 1]);
    const again = await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW });
    assert.equal(again.sent, false);
    assert.equal(log.sends, 1);
  });
  it("com um pedido à Mia sem resposta, o caso passa a aguardar o fornecedor só depois de a resposta sair", async () => {
    const waiting = makeDeps(makeCase(), { miaOpen: true });
    assert.match((await sendCaseReply(waiting.deps, { caseId: "x", now: NOW })).message, /estado «a_aguardar_fornecedor», email para «A aguardar fornecedor»/);
    assert.deepEqual(waiting.log.finished, []);
    await sendCaseReply(waiting.deps, { caseId: "x", after: "a_aguardar_cliente", confirm: true, now: NOW });
    assert.deepEqual(waiting.log.finished, ["a_aguardar_fornecedor"]);
    const closed = makeDeps(makeCase(), { miaOpen: true });
    await sendCaseReply(closed.deps, { caseId: "x", after: "respondido", confirm: true, now: NOW });
    assert.deepEqual(closed.log.finished, ["respondido"]);
  });
  it("não envia se outra execução reservou primeiro, nem com disputa aberta", async () => {
    const a = makeDeps(makeCase(), { reserve: false });
    assert.equal((await sendCaseReply(a.deps, { caseId: "x", confirm: true, now: NOW })).sent, false);
    const b = makeDeps(makeCase(), { dispute: true });
    assert.match((await sendCaseReply(b.deps, { caseId: "x", confirm: true, now: NOW })).message, /disputa/);
    assert.equal(a.log.sends + b.log.sends, 0);
  });
  it("uma recusa certa liberta o caso para nova tentativa", async () => {
    const { deps, log } = makeDeps(makeCase(), { smtp: { ok: false, certain: true, error: "550" } });
    const r = await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW });
    assert.match(r.message, /Nada saiu/);
    assert.equal(log.state?.stage, "falhou");
    assert.equal(log.finished.length, 0);
  });
  it("uma falha incerta nunca se repete às cegas", async () => {
    const opts: { smtp: SmtpResult; inSent: boolean } = { smtp: { ok: false, certain: false, error: "timeout" }, inSent: false };
    const { deps, log } = makeDeps(makeCase(), opts);
    await sendCaseReply(deps, { caseId: "x", confirm: true, now: NOW });
    assert.equal(log.state?.stage, "a_enviar");
    const soon = await sendCaseReply(deps, { caseId: "x", confirm: true, now: new Date(NOW.getTime() + 60_000) });
    assert.match(soon.message, /a decorrer/);
    const later = new Date(NOW.getTime() + 30 * 60_000);
    assert.match((await sendCaseReply(deps, { caseId: "x", confirm: true, now: later })).message, /não se sabe se o email saiu/);
    assert.equal(log.sends, 1);
    opts.inSent = true;
    const found = await sendCaseReply(deps, { caseId: "x", confirm: true, now: later });
    assert.equal(found.sent, true);
    assert.equal(log.sends, 1);
    assert.deepEqual(log.finished, ["a_aguardar_cliente"]);
  });
  it("recusa um destino desconhecido e um caso que não existe", async () => {
    const { deps } = makeDeps(makeCase());
    assert.match((await sendCaseReply(deps, { caseId: "x", after: "lixo", now: NOW })).message, /inválido/);
    assert.match((await sendCaseReply(makeDeps(null).deps, { caseId: "x", now: NOW })).message, /não encontrado/);
  });
});

describe("caixas", () => {
  it("cada loja envia da sua caixa", () => {
    assert.equal(senderOf("rivasylt-de")?.mailbox, "info@rivasylt.it");
    assert.equal(senderOf("alma-vicentina"), null);
    assert.deepEqual(storesOfMailbox("INFO@rivasylt.it"), ["rivasylt-it", "rivasylt-de"]);
    assert.deepEqual(smtpTarget({ host: "imap.hostinger.com" }), { host: "smtp.hostinger.com", port: 465, secure: true });
  });
});
