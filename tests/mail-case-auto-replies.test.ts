import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { templateAutoState } from "../src/lib/cs-auto-templates.ts";
import type { AutoCaseText, AutoContext, AutoOrder, AutoPart, CustomerMail } from "../src/lib/mail/case-auto-core.ts";
import { replyCaseBlocker, replyMailBlocker, replyOrderBlocker, replyTextBlocker } from "../src/lib/mail/case-auto-replies.ts";
import type { SendCase, Thread } from "../src/lib/mail/case-send-core.ts";

const NOW = new Date("2026-12-18T14:00:00Z");
const WROTE = new Date("2026-12-18T08:00:00Z");
const sign = "\n\nRestiamo a sua disposizione.\n\nCordiali saluti,\nServizio Clienti RivaSylt";
const REPLY: Record<number, string> = {
  7: `Buongiorno Sig. Rossi,\n\nla ringraziamo per il suo messaggio. Per poter valutare la sua richiesta relativa all'ordine #9001, la preghiamo di inviarci alcune fotografie dell'articolo ricevuto (fuori dalla confezione) e di indicarci il motivo della restituzione.${sign}`,
  18: `Buongiorno Sig. Rossi,\n\nla ringraziamo per il suo messaggio. Abbiamo preso nota della sua richiesta relativa all'ordine #9001 e stiamo verificando la situazione. Torneremo a scriverle appena possibile.${sign}`,
  5: `Gentile Sig. Rossi,\n\nabbiamo verificato la sua richiesta. L'ordine #9001 è già stato elaborato e non è più possibile annullarlo.\n\nDopo averlo ricevuto, potrà restituirlo entro 30 giorni, secondo la nostra politica di reso: https://riva-sylt.it/policies/refund-policy${sign}`,
  49: "Cara Maria,\n\nAbbiamo riscontrato un'irregolarità nel tuo indirizzo di consegna. Ti preghiamo di inviarci il tuo indirizzo completo.\n\nBuona settimana e buoni acquisti,\nRivaSylt di Giovanna",
};
const LAST: Record<number, string> = {
  7: "Buongiorno, vorrei restituire l'articolo e avere il rimborso.",
  18: "Vorrei annullare l'ordine, ho ordinato per errore.",
  5: "Vorrei annullare l'ordine, ho ordinato per errore.",
  49: "",
};
const TYPE: Record<number, string> = { 7: "devolucao", 18: "cancelamento", 5: "cancelamento", 49: "alteracao_morada" };

const makeCase = (n: number, over: Partial<SendCase> = {}): SendCase => ({
  id: "a1",
  store: "rivasylt-it",
  status: "para_aprovar",
  decision: null,
  decidedAt: null,
  customerName: "Rossi",
  customerEmail: "rossi@example.com",
  language: "IT",
  orderNumber: "#9001",
  templateLabel: "",
  proposedReply: REPLY[n],
  proposedReplyPt: "",
  timeline: n === 49 ? [{ n: 1, at: WROTE, summary: "Rotina" }] : [{ n: 1, at: WROTE, summary: "1.º email", role: "cliente" }],
  openedAt: WROTE,
  compensationStatus: null,
  attachments: [],
  sendState: null,
  ...over,
});
const text = (n: number, over: Partial<AutoCaseText> = {}): AutoCaseText => ({
  id: "a1",
  orderNumber: "#9001",
  issueType: TYPE[n],
  templateLabel: "",
  threat: false,
  customerText: LAST[n],
  allText: "",
  ...over,
});
const ctx = (n: number, over: Partial<AutoContext> = {}): AutoContext => ({
  template: { number: n, autoSend: true, alwaysManual: false, deleted: false, approvedClean: 40 },
  classification: "amarelo",
  decisionQuestion: "",
  managerNote: "",
  hasCompensation: false,
  hasPfDispute: false,
  followUpOpen: false,
  discountGiven: false,
  lastEmail: over.lastEmail ?? LAST[n],
  lastOriginal: over.lastEmail ?? LAST[n],
  own: text(n, over.lastEmail ? { customerText: over.lastEmail } : {}),
  related: [],
  ...over,
});
const order = (over: Partial<AutoOrder> = {}): AutoOrder => ({
  name: "#9001",
  email: "Rossi@example.com",
  createdAt: new Date("2026-12-17T12:00:00Z"),
  cancelled: false,
  refunded: false,
  anyDispute: false,
  fulfillmentStatus: "UNFULFILLED",
  fulfillments: [],
  ...over,
});
const part = (over: Partial<AutoPart> = {}): AutoPart => ({
  status: "Fulfilled",
  tracking: "T1",
  localTracking: "",
  event: new Date("2026-12-16T10:00:00Z"),
  eventText: "Delivered",
  day: null,
  ...over,
});
const shipped = { fulfillmentStatus: "FULFILLED", fulfillments: [{ createdAt: WROTE, displayStatus: "FULFILLED", tracking: ["T1"] }] };
const ALL = [5, 7, 18, 49];
const EXTRA = [
  "Avete anche il cappotto verde?",
  "Dov'è adesso il pacco?",
  "Qual è il codice di tracciamento?",
  "Chi paga la spedizione?",
  "A quale indirizzo lo mando?",
  "Mi serve anche la fattura.",
  "Ho anche una domanda sul giubbotto.",
  "Potete chiamarmi?",
];

describe("templateAutoState", () => {
  const t = { number: 7, autoSend: true, alwaysManual: false, approvedClean: 27 };
  it("só diz ativo quando sai mesmo", () => {
    assert.equal(templateAutoState(t), "ativo");
    assert.equal(templateAutoState({ ...t, autoSend: false }), "desligado");
    assert.equal(templateAutoState({ ...t, approvedClean: 26 }), "faltam_aprovacoes");
    assert.equal(templateAutoState({ ...t, number: 21 }), "nao_preparado");
    assert.equal(templateAutoState({ ...t, alwaysManual: true }), "sempre_manual");
    assert.equal(templateAutoState({ ...t, number: 49, approvedClean: 1 }), "ativo");
  });
});

describe("replyCaseBlocker", () => {
  const why = (n: number, x: Partial<AutoContext> = {}, c: Partial<SendCase> = {}, now = NOW) => replyCaseBlocker(makeCase(n, c), ctx(n, x), now);
  it("deixa sair o caso normal de cada template", () => {
    for (const n of ALL) assert.equal(why(n), null, `#${n}`);
    assert.equal(why(49, { classification: "" }), null);
  });
  it("em todos: ameaça, disputa, compensação, pergunta, nota, anexo ou visto desligado retêm", () => {
    for (const n of ALL) {
      const t = ctx(n).template!;
      assert.match(why(n, { template: { ...t, autoSend: false } })!, /desligado/);
      assert.match(why(n, { own: text(n, { threat: true }) })!, /ameaça/);
      assert.match(why(n, { related: [text(n, { id: "b", customerText: "Contatterò il mio avvocato", issueType: "outro" })] })!, /ameaçou/);
      assert.match(why(n, { hasCompensation: true })!, /compensação/);
      assert.match(why(n, { hasPfDispute: true })!, /disputa/);
      assert.match(why(n, { decisionQuestion: "Autoriza 8 €?" })!, /pergunta/);
      assert.match(why(n, { managerNote: "muda" })!, /nota/);
      assert.match(why(n, { classification: "vermelho" })!, /classificação/);
      assert.match(why(n, { own: text(n, { issueType: "outro" }) })!, /tipo do caso/);
      assert.match(why(n, {}, { attachments: [{ name: "x" }] })!, /anexos/);
      assert.match(why(n, {}, { decision: "aprovado" })!, /decisão/);
      assert.match(why(n, {}, { orderNumber: "#9001 #9002" })!, /exatamente uma/);
      assert.match(why(n, {}, { timeline: [{ at: NOW, summary: "Rejeitado: muda" }] })!, /rejeitada/);
    }
  });
  it("o aviso da rotina com a hora da resposta não é uma pergunta; outra coisa é", () => {
    const q = "Envio simples à espera de um sim: é a 2.ª resposta de cancelamento, devida desde as 13:10 de hoje.";
    assert.equal(why(5, { decisionQuestion: q }), null);
    assert.equal(why(5, { decisionQuestion: `${q} O cliente voltou a insistir às 16:11.` }), null);
    assert.match(why(5, { decisionQuestion: `${q} Reembolsar um dos artigos?` })!, /pergunta/);
    assert.match(why(18, { decisionQuestion: q })!, /pergunta/);
    assert.match(why(7, { decisionQuestion: q })!, /pergunta/);
  });
  it("cancelamento: pedir o reembolso da compra é normal; queixa ou outro assunto não", () => {
    for (const n of [5, 18]) {
      for (const s of ["Annullate l'ordine e rimborsate l'importo sulla carta di credito", "Per errore ne ho presi due, togliete un maglione prima che venga spedito"]) {
        assert.equal(why(n, { lastEmail: s }), null, s);
      }
      for (const s of ["Annullate o contesto il pagamento", "Annullate, siete dei truffatori"]) assert.match(why(n, { lastEmail: s })!, /ameaçou/, s);
      for (const s of ["Annullate oppure cambio taglia", "Annullate, quando arriva?", "Annullate, l'indirizzo è sbagliato", "Annullate, è difettoso"]) assert.match(why(n, { lastEmail: s })!, /outro assunto/, s);
      assert.match(why(n, { lastEmail: "Annullo per un rimborso parziale" })!, /parcial/);
      assert.match(why(n, { lastEmail: "Buongiorno, grazie" })!, /não é claro/);
    }
  });
  it("respeita as 4 horas da 1.ª e a hora mínima da 2.ª", () => {
    assert.match(why(18, {}, {}, new Date("2026-12-18T11:59:00Z"))!, /4 h depois/);
    assert.equal(why(18, {}, {}, new Date("2026-12-18T12:00:00Z")), null);
    assert.match(why(5, {}, { cancelSecondDueAt: new Date("2026-12-18T14:01:00Z") })!, /hora mínima/);
  });
  it("devolução: só o primeiro contacto, sem troca, sem fotografias e com o artigo recebido", () => {
    assert.equal(why(7, { lastEmail: "I would like to return order #9001. How do I return it for a refund?" }, { language: "EN" }), null);
    // O motivo já veio: pedi-lo outra vez era não ter lido o email.
    assert.match(why(7, { lastEmail: "I would like to return order #9001, sleeves are very tight." }, { language: "EN" })!, /pode não responder/);
    assert.match(why(7, { lastEmail: "Vorrei il reso, allego le foto" })!, /fotografias/);
    assert.match(why(7, { hasPhotos: true })!, /fotografias/);
    assert.match(why(7, { lastEmail: "Vorrei il reso oppure sostituire con una XL" })!, /outro assunto/);
    assert.match(why(7, { lastEmail: "Non ho ancora ricevuto il pacco, voglio il rimborso" })!, /não recebeu/);
    assert.match(why(7, { lastEmail: "Vorrei annullare e avere il rimborso" })!, /cancelamento/);
    assert.match(why(7, { lastEmail: "Buongiorno, bel cappotto" })!, /não é claro/);
  });
  it("uma pergunta ou um assunto a mais fica para aprovação, mesmo com o texto do template", () => {
    for (const x of EXTRA) {
      for (const n of [5, 18]) assert.ok(why(n, { lastEmail: `Vorrei annullare l'ordine. ${x}` }), `#${n} ${x}`);
      assert.ok(why(7, { lastEmail: `Vorrei restituire il maglione. ${x}` }), `#7 ${x}`);
    }
    assert.match(why(18, { lastOriginal: "" })!, /falta o texto/);
  });
  it("morada: só quando o cliente nunca escreveu e não há outro caso igual", () => {
    assert.match(why(49, { lastEmail: "Dove è il pacco?" })!, /já escreveu/);
    assert.match(why(49, { related: [text(49, { id: "b" })] })!, /outro caso/);
  });
});

describe("replyOrderBlocker", () => {
  const why = (n: number, o: Partial<AutoOrder> = {}, parts: AutoPart[] | null = null) => replyOrderBlocker(makeCase(n), n, order(o), parts, NOW);
  const address = { warning: true, asked: false };
  it("em todos: outra encomenda, outro email, cancelada, reembolsada ou com disputa", () => {
    for (const n of ALL) {
      assert.match(replyOrderBlocker(makeCase(n), n, null, null, NOW)!, /Shopify/);
      assert.match(why(n, { name: "#9002" })!, /outra/);
      assert.match(why(n, { email: "x@example.com" })!, /email/);
      assert.match(why(n, { cancelled: true })!, /cancelada/);
      assert.match(why(n, { refunded: true })!, /reembolso/);
      assert.match(why(n, { anyDispute: true })!, /disputa/);
    }
  });
  it("cancelamento: por expedir ou a caminho, nunca entregue nem com mais de 15 dias", () => {
    for (const n of [5, 18]) {
      assert.equal(why(n), null);
      assert.equal(why(n, shipped, [part({ status: "In transit" })]), null);
      assert.match(why(n, shipped, [part()])!, /entregue/);
      assert.match(why(n, shipped, null)!, /PrimeFlow/);
      assert.match(why(n, { createdAt: new Date("2026-12-01T12:00:00Z") })!, /15 dias/);
    }
  });
  it("devolução: tudo entregue e dentro dos 30 dias", () => {
    assert.equal(why(7, shipped, [part()]), null);
    assert.match(why(7, shipped, [part(), part({ status: "In transit" })])!, /toda entregue/);
    assert.match(why(7, shipped, null)!, /PrimeFlow/);
    assert.match(why(7, shipped, [part({ event: null })])!, /30 dias/);
    assert.match(why(7, shipped, [part({ event: new Date("2026-11-10T10:00:00Z") })])!, /30 dias/);
  });
  it("morada: por expedir, com o aviso ainda lá e sem pedido anterior", () => {
    assert.equal(why(49, { address }), null);
    assert.match(why(49)!, /ler a morada/);
    assert.match(why(49, { address: { warning: false, asked: false } })!, /já não tem aviso/);
    assert.match(why(49, { address: { warning: true, asked: true } })!, /já mandou/);
    assert.match(why(49, { ...shipped, address })!, /por expedir/);
  });
});

describe("replyTextBlocker", () => {
  const why = (n: number, s = REPLY[n], c: Partial<SendCase> = {}) => replyTextBlocker(makeCase(n, { proposedReply: s, ...c }), n);
  it("aceita o texto de cada template e as variantes habituais", () => {
    for (const n of ALL) assert.equal(why(n), null, `#${n}`);
    assert.equal(why(18, REPLY[18].replace("relativa all'ordine #9001", "di annullare uno dei due maglioni dell'ordine #9001")), null);
    assert.equal(why(5, REPLY[5].replace("annullarlo", "togliere uno dei due maglioni").replace("restituirlo", "restituire l'articolo")), null);
    assert.equal(why(7, REPLY[7].replace("dell'articolo ricevuto (fuori dalla confezione)", "della giacca ricevuta, fuori dalla confezione,")), null);
  });
  it("aceita inglês, alemão e neerlandês", () => {
    const en = (b: string) => `Dear Mary,\n\nThank you for getting in touch. ${b}\n\nWe remain at your disposal.\n\nKind regards,\nCustomer Service Marlow & Co`;
    const uk = { language: "EN", store: "marlow-and-co" };
    assert.equal(why(7, en("So that we can look into your request regarding order #9001, could you please send us a few photos of the jacket you received, taken out of the packaging?"), uk), null);
    assert.equal(why(18, en("We have taken note of your request regarding order #9001 and are looking into it. We will contact you again as soon as possible."), uk), null);
    assert.equal(why(5, en("Order #9001 has already been processed and can no longer be cancelled. Once you have received it, you can return it within 30 days, in accordance with our return policy: https://marlowandco.uk/policies/refund-policy"), uk), null);
    const de = `Guten Tag Herr Rossi,\n\nvielen Dank für Ihre Nachricht. Wir haben Ihre Anfrage zur Bestellung #9001 notiert und prüfen die Situation. Wir melden uns so bald wie möglich bei Ihnen.\n\nMit freundlichen Grüßen,\nKundenservice RivaSylt`;
    assert.equal(why(18, de, { language: "DE", store: "rivasylt-de" }), null);
    const nl = `Beste heer Rossi,\n\nBedankt voor uw bericht. Wij hebben uw verzoek over bestelling #9001 genoteerd en controleren de situatie. Wij nemen zo snel mogelijk contact met u op.\n\nMet vriendelijke groet,\nKlantenservice Monique Amsterdam`;
    assert.equal(why(18, nl, { language: "NL", store: "monique-amsterdam" }), null);
    assert.match(why(18, nl, { language: "FR" })!, /idioma/);
  });
  it("qualquer frase a mais retém: oferta, reembolso, rastreio, troca ou ligação", () => {
    const add = (n: number, s: string) => REPLY[n].replace("Restiamo a sua", `${s}\n\nRestiamo a sua`);
    for (const n of [5, 7, 18]) {
      for (const s of ["Le offriamo il codice 20RIVA.", "Le rimborseremo l'importo.", "L'ordine è già stato spedito.", "Stiamo verificando anche la sostituzione.", "Valuteremo il caso"]) {
        assert.match(why(n, add(n, s))!, /frase que não é/, s);
      }
      assert.match(why(n, add(n, "https://example.com/x"))!, /ligação/);
      assert.match(why(n, REPLY[n].replaceAll("#9001", "#9002"))!, /número da encomenda/);
      assert.match(why(n, REPLY[n].replace("Servizio Clienti RivaSylt", "Servizio Clienti"))!, /assinatura/);
      assert.match(why(n, REPLY[n].replace(/^.*,\n/, "Gentile Sig. Rossi: la rimborseremo,\n"))!, /saudação/);
    }
    assert.match(why(5, REPLY[5].replace("30 giorni", "60 giorni"))!, /frase que não é/);
    assert.match(why(5, REPLY[5].replace("riva-sylt.it/policies/refund-policy", "riva-sylt.it/policies/shipping-policy"))!, /ligação/);
    assert.match(why(5, REPLY[5].replace(/\n\nDopo[^\n]*/, ""))!, /ligação da política/);
    assert.match(why(18, REPLY[18].replace(" Torneremo a scriverle appena possibile.", ""))!, /falta ao texto/);
    assert.match(why(49, REPLY[49].replace("completo.", "completo per poter spedire."))!, /morada/);
    assert.match(why(49, REPLY[49], { store: "essenza-vera" })!, /morada/);
  });
});

describe("replyMailBlocker", () => {
  const msg = { folder: "Por aprovar", uid: 7, date: WROTE, messageId: "<a@x>", references: [], subject: "Ordine", text: "x" };
  const thread = (sent: [string, string][] = [], received = [msg]): Thread => ({
    received,
    sent: sent.map(([at, t], i) => ({ date: new Date(at), messageId: `<s${i}>`, text: t })),
  });
  const mail = (n: number, extra: string[] = [], complete = true): CustomerMail => ({
    complete,
    emails: [LAST[n], ...extra].filter(Boolean).map((t) => ({ date: WROTE, subject: "Ordine", text: t })),
  });
  const why = (n: number, t: Thread, m = mail(n), now = NOW) => replyMailBlocker(makeCase(n), n, t, m, now);
  const FIRST: [string, string] = ["2026-12-18T11:30:00Z", REPLY[18]];

  it("deixa sair o caso normal de cada template", () => {
    assert.equal(why(7, thread()), null);
    assert.equal(why(18, thread()), null);
    assert.equal(why(5, thread([FIRST])), null);
    assert.equal(why(49, thread([], [])), null);
  });
  it("lê todos os emails do cliente", () => {
    for (const n of [5, 7, 18]) {
      const t = thread(n === 5 ? [FIRST] : []);
      assert.match(why(n, t, mail(n, [], false))!, /todos os emails/);
      assert.match(why(n, t, mail(n, ["Vi denuncio"]))!, /ameaçou/);
      assert.match(why(n, thread([], []))!, /não escreveu/);
    }
    assert.match(why(49, thread())!, /já escreveu/);
  });
  it("um assunto a mais em qualquer email ainda sem resposta completa retém, mesmo que o caso não o tenha", () => {
    for (const x of EXTRA) {
      for (const n of [5, 7, 18]) assert.ok(why(n, thread(n === 5 ? [FIRST] : []), mail(n, [x])), `#${n} ${x}`);
    }
    // Um email nosso pelo meio não prova que lhe respondemos a tudo.
    const old: CustomerMail = { complete: true, emails: [...mail(7).emails, { date: new Date("2026-12-10T08:00:00Z"), subject: "", text: EXTRA[0] }] };
    assert.ok(why(7, thread([["2026-12-11T08:00:00Z", "Sul suo ordine #9001"]]), old));
    assert.ok(why(18, thread(), mail(18, ["Ho cambiato idea"])));
    const one = (x: Partial<CustomerMail["emails"][number]>): CustomerMail => ({ complete: true, emails: [{ date: WROTE, subject: "", text: LAST[18], ...x }] });
    const header = "Il giorno 18 dic 2026 alle 09:00 RivaSylt <info@example.com> ha scritto:\n";
    assert.equal(why(18, thread(), one({ quoted: `${header}> Grazie per il suo ordine` })), null);
    assert.match(why(18, thread(), one({ quoted: `${header}> Grazie\n\nVorrei la taglia M verde invece` }))!, /por baixo/);
    assert.match(why(18, thread(), one({ quoted: "Il vostro servizio mi ha scritto:\navete la taglia M?" }))!, /por baixo/);
    assert.match(why(18, thread(), one({ quoted: "Il maglione blu però lo tengo.\nIl giorno 18 dic 2026 RivaSylt ha scritto:\n> Grazie" }))!, /por baixo/);
    assert.match(why(18, thread(), one({ files: true }))!, /anexos/);
    assert.match(why(18, thread(), one({ subject: "Re: ordine 9001, avete la taglia M in verde?" }))!, /assunto/);
    const subject = (s: string): CustomerMail => ({ complete: true, emails: [{ date: WROTE, subject: s, text: LAST[18] }] });
    assert.ok(why(18, thread(), subject("Taglia verde?")));
    assert.equal(why(18, thread(), subject("Re: Ordine #9001 confermato")), null);
  });
  it("a 2.ª só sai 2 h 30 depois de a 1.ª ter mesmo saído, e uma vez", () => {
    assert.match(why(5, thread())!, /não está em Enviados/);
    assert.match(why(5, thread([["2026-12-18T11:31:00Z", REPLY[18]]]))!, /2 h 30/);
    assert.match(why(5, thread([FIRST, ["2026-12-18T13:00:00Z", REPLY[5]]]))!, /não é possível cancelar/);
    assert.match(why(5, thread([FIRST, ["2026-12-18T13:00:00Z", "Altro"]]))!, /outro email/);
    assert.match(why(5, thread([[FIRST[0], REPLY[18].replace("#9001", "#8000")]]))!, /não está em Enviados/);
  });
  it("não repete a 1.ª, o pedido de fotografias nem o da morada", () => {
    assert.match(why(18, thread([FIRST]))!, /já saiu/);
    assert.match(why(18, thread(), mail(18), new Date("2026-12-18T11:00:00Z"))!, /4 h/);
    assert.match(why(7, thread([["2026-12-10T10:00:00Z", REPLY[7]]]))!, /fotografias/);
    assert.match(why(7, thread([["2026-12-18T10:00:00Z", "Altro"]]))!, /já respondemos/);
    assert.match(why(49, thread([["2026-12-17T10:00:00Z", REPLY[49]]], []))!, /já lhe pedimos/);
  });
});
