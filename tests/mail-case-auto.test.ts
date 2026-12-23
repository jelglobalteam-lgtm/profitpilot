import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  asksCancel,
  notesCancel,
  autoCaseBlocker,
  autoMailBlocker,
  autoOrderBlocker,
  autoTextBlocker,
  autoTransitBlocker,
  hasRisk,
  type AutoCaseText,
  type AutoContext,
  type AutoOrder,
  type AutoPart,
  type CustomerMail,
} from "../src/lib/mail/case-auto-core.ts";
import { sendCaseReply, type AutoGate, type SendCase, type SendDeps, type Thread } from "../src/lib/mail/case-send-core.ts";

const NOW = new Date("2026-12-18T14:00:00Z");
const TRACK = "4PX3000000000001CN";
const REPLY = `Gentile Sig. Rossi,

la ringraziamo per il suo messaggio. L'ordine #9001 è già stato spedito, con codice di tracciamento ${TRACK}, che può seguire qui: https://riva-sylt.it/apps/parcelpanel

La consegna è prevista entro 7-15 giorni lavorativi dalla spedizione.

Restiamo a sua disposizione.

Cordiali saluti,
Servizio Clienti RivaSylt`;

const makeCase = (over: Partial<SendCase> = {}): SendCase => ({
  id: "a1",
  store: "rivasylt-it",
  status: "para_aprovar",
  decision: null,
  decidedAt: null,
  deletedAt: null,
  customerName: "Rossi",
  customerEmail: "rossi@example.com",
  language: "IT",
  orderNumber: "#9001",
  templateLabel: "Estado da encomenda dentro do prazo (expedida)",
  proposedReply: REPLY,
  proposedReplyPt: "",
  timeline: [{ n: 1, at: new Date("2026-12-18T08:00:00Z"), summary: "1.º email", role: "cliente" }],
  openedAt: new Date("2026-12-18T08:00:00Z"),
  updatedAt: new Date("2026-12-18T10:00:00Z"),
  compensationStatus: null,
  attachments: [],
  sendState: null,
  ...over,
});
const text = (over: Partial<AutoCaseText> = {}): AutoCaseText => ({
  id: "a1",
  orderNumber: "#9001",
  issueType: "estado_encomenda",
  templateLabel: "Estado da encomenda dentro do prazo (expedida)",
  threat: false,
  customerText: "Buongiorno, quando arriva il mio ordine?",
  allText: "Shopify: paga, expedida, sem reembolsos nem disputas.",
  ...over,
});
const ctx = (over: Partial<AutoContext> = {}): AutoContext => ({
  template: { number: 1, autoSend: true, alwaysManual: false, deleted: false, approvedClean: 29 },
  classification: "verde",
  decisionQuestion: "",
  managerNote: "",
  hasCompensation: false,
  hasPfDispute: false,
  followUpOpen: false,
  discountGiven: false,
  lastEmail: "Buongiorno, quando arriva il mio ordine?",
  lastOriginal: over.lastEmail ?? "Buongiorno, quando arriva il mio ordine?",
  own: text(),
  related: [],
  ...over,
});
const order = (over: Partial<AutoOrder> = {}): AutoOrder => ({
  name: "#9001",
  email: "Rossi@example.com",
  createdAt: new Date("2026-12-14T12:00:00Z"),
  cancelled: false,
  refunded: false,
  anyDispute: false,
  fulfillmentStatus: "FULFILLED",
  fulfillments: [{ createdAt: new Date("2026-12-15T03:38:00Z"), displayStatus: "FULFILLED", tracking: [TRACK] }],
  ...over,
});

describe("asksCancel", () => {
  it("apanha o pedido em qualquer idioma e por outras palavras", () => {
    for (const s of [
      "Vorrei annullare l'ordine",
      "potete stornare l’acquisto?",
      "Non la voglio più",
      "non voglio piu il giubbotto",
      "Non mi interessa più, grazie",
      "non mi serve più",
      "ci ho ripensato",
      "ho cambiato idea",
      "Rinuncio all'acquisto",
      "vorrei la disdetta",
      "per favore bloccate l'ordine",
      "non spedite il pacco",
      "Bitte stornieren Sie meine Bestellung",
      "ich möchte die Bestellung nicht mehr",
      "Ich widerrufe den Kauf",
      "ik wil mijn bestelling annuleren",
      "ik hoef het niet meer",
      "Please cancel my order",
      "I don't want it anymore",
      "I no longer need the coat",
      "Quero cancelar a encomenda",
      "já não quero o casaco",
    ])
      assert.ok(asksCancel(s), s);
  });
  it("não confunde uma pergunta normal com um cancelamento", () => {
    for (const s of [
      "Buongiorno, quando arriva il mio ordine? Non ho ancora ricevuto niente",
      "Vorrei sapere se il mio ordine è stato spedito, grazie",
      "Wann kommt mein Paket an?",
      "Wanneer wordt mijn pakket bezorgd?",
      "Where is my order? I have not received it",
      "Quando chega a minha encomenda?",
    ])
      assert.equal(asksCancel(s), false, s);
  });
});

describe("notesCancel", () => {
  it("apanha o pedido contado nas notas, sem se enganar com o resto", () => {
    for (const s of ["Cliente pede para cancelar", "diz que já não quer o casaco", "Cliente: não quer receber a encomenda"]) assert.ok(notesCancel(s), s);
    for (const s of ["não quer uma previsão, quer uma data", "Le confermiamo che il suo ordine è stato ricevuto", "não precisa de confirmação"])
      assert.equal(notesCancel(s), false, s);
  });
  it("«confermiamo l'ordine» não é um pedido para parar a encomenda", () => {
    assert.equal(asksCancel("Le confermiamo che il suo ordine è arrivato"), false);
  });
});

describe("autoCaseBlocker", () => {
  const why = (c: Partial<SendCase>, x: Partial<AutoContext> = {}) => autoCaseBlocker(makeCase(c), ctx(x));
  it("deixa sair a pergunta simples sobre a encomenda", () => assert.equal(why({}), null));
  it("quem pediu cancelamento fica sempre para aprovação, também noutro caso ou só na cronologia", () => {
    assert.match(why({}, { own: text({ customerText: "Voglio annullare" }) })!, /cancelamento/);
    assert.match(why({}, { own: text({ allText: "Cliente 02/12: pede para cancelar." }) })!, /cancelamento/);
    assert.match(why({}, { related: [text({ id: "b2", issueType: "cancelamento" })] })!, /outro caso/);
    assert.match(why({}, { related: [text({ id: "b2", templateLabel: "Cancelamento: 1.ª resposta (vamos verificar)" })] })!, /outro caso/);
    assert.match(why({}, { related: [text({ id: "b2", customerText: "non la voglio più" })] })!, /outro caso/);
  });
  it("só com o botão ligado, o template certo e as 27 aprovações", () => {
    const t = ctx().template!;
    assert.match(why({}, { template: null })!, /template/);
    assert.match(why({}, { template: { ...t, autoSend: false } })!, /desligado/);
    assert.match(why({}, { template: { ...t, alwaysManual: true } })!, /desligado/);
    assert.match(why({}, { template: { ...t, deleted: true } })!, /template/);
    assert.match(why({}, { template: { ...t, approvedClean: 26 } })!, /27/);
    for (const number of [5, 7, 18, 49]) assert.match(why({}, { template: { ...t, number } })!, /não tem envio automático/);
  });
  it("ameaça, compensação, disputa, nota, pergunta ou caso não verde ficam para aprovação", () => {
    assert.match(why({}, { classification: "vermelho" })!, /classificação/);
    assert.match(why({}, { classification: "amarelo" })!, /classificação/);
    assert.match(why({}, { classification: "" })!, /classificação/);
    assert.match(why({}, { own: text({ threat: true }) })!, /ameaça/);
    assert.match(why({}, { related: [text({ id: "b", threat: true })] })!, /ameaça/);
    assert.match(why({}, { hasCompensation: true })!, /compensação/);
    assert.match(why({}, { hasPfDispute: true })!, /disputa/);
    assert.match(why({}, { decisionQuestion: "Reembolsar?" })!, /pergunta/);
    assert.match(why({}, { managerNote: "muda o tom" })!, /nota/);
    assert.match(why({}, { own: text({ customerText: "Contatterò il mio avvocato" }) })!, /queixa/);
    assert.match(why({}, { own: text({ issueType: "alteracao_morada" }) })!, /só uma pergunta/);
    assert.match(why({ decision: "aprovado" })!, /decisão/);
    assert.match(why({ status: "a_aguardar_cliente" })!, /está em/);
  });
  it("retém se o último email fala de outra coisa ou a proposta foi rejeitada", () => {
    assert.match(why({}, { lastEmail: "Quando arriva? Posso cambiare la taglia?" })!, /outro assunto/);
    assert.match(why({}, { lastEmail: "Quando devo pagare?" })!, /outro assunto/);
    assert.match(why({}, { lastEmail: "Dov'è il mio ordine? Avete anche il cappotto verde?" })!, /pode não responder/);
    assert.match(why({}, { lastEmail: "Buongiorno" })!, /não é claro/);
    assert.match(why({}, { lastEmail: "\n" })!, /falta o texto/);
    const base = makeCase().timeline;
    assert.match(why({ timeline: [...base, { at: NOW, summary: "Rejeitado: muda" }] })!, /rejeitada/);
    assert.match(why({ timeline: [...base, { at: null, summary: "Rejeitado: muda" }] })!, /rejeitada/);
    assert.match(why({ orderNumber: "#9001, #9002" })!, /exatamente uma/);
  });
});

describe("autoOrderBlocker", () => {
  const why = (o: Partial<AutoOrder>) => autoOrderBlocker(makeCase(), order(o), NOW);
  it("só com a encomenda toda expedida, dentro do prazo e sem problemas", () => {
    assert.equal(why({}), null);
    assert.match(autoOrderBlocker(makeCase(), null, NOW)!, /Shopify/);
    assert.match(why({ name: "#9002" })!, /outra/);
    assert.match(why({ email: "outra@example.com" })!, /email/);
    assert.match(why({ cancelled: true })!, /cancelada/);
    assert.match(why({ refunded: true })!, /reembolso/);
    assert.match(why({ anyDispute: true })!, /disputa/);
    assert.match(why({ fulfillmentStatus: "PARTIALLY_FULFILLED" })!, /expedida/);
    assert.match(why({ createdAt: new Date("2026-12-01T12:00:00Z") })!, /15 dias/);
    const f = order().fulfillments[0];
    assert.match(why({ fulfillments: [{ ...f, tracking: [] }] })!, /rastreio/);
    for (const displayStatus of ["DELIVERED", "ATTEMPTED_DELIVERY", "NOT_DELIVERED", "READY_FOR_PICKUP"]) {
      assert.match(why({ fulfillments: [{ ...f, displayStatus }] })!, /envio está em/);
    }
  });
});

describe("autoTextBlocker", () => {
  const why = (proposedReply: string, o: Partial<AutoOrder> = {}, c: Partial<SendCase> = {}) =>
    autoTextBlocker(makeCase({ proposedReply, ...c }), order(o));
  it("aceita o texto do template, com e sem a data de expedição", () => {
    assert.equal(why(REPLY), null);
    assert.equal(why(REPLY.replace("è già stato spedito", "è stato spedito il 15 dicembre")), null);
    assert.equal(why(REPLY.replace("parcelpanel", `parcelpanel?nums=${TRACK}`)), null);
  });
  it("aceita o template em alemão, neerlandês e inglês", () => {
    const de = `Guten Tag Herr Rossi,\n\nvielen Dank für Ihre Nachricht. Die Bestellung #9001 wurde bereits versendet. Sendungsnummer: ${TRACK}. Sie können die Sendung hier verfolgen: https://riva-sylt.it/apps/parcelpanel\n\nDie Lieferung liegt im vorgesehenen Zeitraum von 7 bis 15 Werktagen ab Versand.\n\nWir stehen Ihnen gerne zur Verfügung.\n\nMit freundlichen Grüßen,\nKundenservice RivaSylt`;
    assert.equal(why(de, {}, { language: "DE", store: "rivasylt-de" }), null);
    const nl = `Beste heer Rossi,\n\nBedankt voor uw bericht. Bestelling #9001 is al verzonden met trackingcode ${TRACK}, die u hier kunt volgen: https://moniqueamsterdam.nl/apps/parcelpanel\n\nDe levertijd is 7 tot 15 werkdagen na verzending, u kunt het pakket volgen.\n\nWe staan tot uw beschikking.\n\nMet vriendelijke groet,\nKlantenservice Monique Amsterdam`;
    assert.equal(why(nl, {}, { language: "NL", store: "monique-amsterdam" }), null);
    const en = `Dear Mr Rossi,\n\nThank you for your message. Order #9001 has already been shipped with tracking number ${TRACK}, which you can follow here: https://marlowandco.uk/apps/parcelpanel\n\nDelivery takes 7 to 15 working days from dispatch.\n\nPlease do not hesitate to contact us.\n\nKind regards,\nCustomer Service Marlow & Co`;
    // «dispatch» sem mais nada não chega: a frase do prazo é reconhecida pelos 7 a 15 dias.
    assert.equal(why(en, {}, { language: "EN", store: "marlow-and-co" }), null);
    assert.match(why(REPLY, {}, { language: "PT" })!, /idioma/);
  });
  it("não diz a data de expedição se saiu mais de 3 dias depois, nem outra data", () => {
    const dated = REPLY.replace("è già stato spedito", "è stato spedito il 15 dicembre");
    assert.match(why(dated, { createdAt: new Date("2026-12-11T12:00:00Z") })!, /data/);
    assert.match(why(REPLY.replace("è già stato spedito", "è stato spedito il 14 dicembre"))!, /data/);
    assert.match(why(REPLY.replace("è già stato spedito", "è stato spedito il 15/12"))!, /número/);
  });
  it("retém ofertas, outras ligações, outros números e frases a mais", () => {
    const add = (s: string) => REPLY.replace("Restiamo a sua", `${s}\n\nRestiamo a sua`);
    assert.match(why(add("Le offriamo il codice 20RIVA."))!, /número|frase/);
    assert.match(why(add("Le offriamo uno sconto."))!, /sai do template/);
    assert.match(why(add("Stiamo ancora verificando la modifica di taglia richiesta."))!, /sai do template/);
    assert.match(why(add("Il pacco parte da Milano."))!, /frase que não é/);
    assert.match(why(add("Veda https://example.com/grazie"))!, /ligação/);
    assert.match(why(REPLY.replaceAll(TRACK, "4PX3000000000009CN"))!, /rastreio atual/);
    assert.match(why(REPLY.replace("#9001", "#9002"))!, /número da encomenda/);
    assert.match(why(REPLY.replace("7-15", "5-10"))!, /prazo/);
    const f = order().fulfillments[0];
    assert.match(why(REPLY, { fulfillments: [f, { ...f, tracking: ["4PX3000000000002CN"] }] })!, /rastreio atual/);
  });
});

const part = (over: Partial<AutoPart> = {}): AutoPart => ({
  status: "In transit",
  tracking: TRACK,
  localTracking: "6120000000001",
  event: new Date("2026-12-17T07:24:00Z"),
  eventText: "17-12-2026 08:24 : Shipment arrived at facility",
  day: { day: 17, month: 12 },
  ...over,
});

describe("autoTransitBlocker", () => {
  const why = (p: Partial<AutoPart>) => autoTransitBlocker(order(), [part(p)], NOW);
  it("não diz «dentro do prazo» de uma encomenda entregue, com problema ou parada", () => {
    assert.equal(why({}), null);
    assert.match(autoTransitBlocker(order(), null, NOW)!, /PrimeFlow/);
    assert.match(autoTransitBlocker(order(), [], NOW)!, /PrimeFlow/);
    assert.match(why({ status: "Fulfilled" })!, /Fulfilled/);
    assert.match(why({ status: "In transit - Alert" })!, /Alert/);
    assert.match(why({ eventText: "Failed delivery: recipient was not at home" })!, /problema/);
    assert.match(why({ event: null })!, /data/);
    assert.match(why({ event: new Date("2026-12-09T07:00:00Z") })!, /sem movimento há mais de 8/);
    assert.match(why({ event: new Date("2026-12-12T07:00:00Z"), eventText: "Parcel information received" })!, /mais de 5/);
    assert.match(why({ tracking: "4PX3000000000009CN" })!, /não é o do Shopify/);
  });
});

describe("template n.º 13, atraso ou envio parado", () => {
  const DELAY = `Buongiorno Sig. Rossi,

la ringraziamo per il suo messaggio e ci scusiamo per il ritardo dell'ordine #9001. Il pacco è in transito: l'ultimo aggiornamento è del 17 dicembre.

Stiamo seguendo la spedizione e la ricontatteremo non appena ci saranno novità. Può seguirla anche qui, con il codice ${TRACK}: https://riva-sylt.it/apps/parcelpanel

Per il disagio, le offriamo il codice 20RIVA, con il 20% di sconto sul prossimo acquisto.

Cordiali saluti,
Servizio Clienti RivaSylt`;
  const old = { createdAt: new Date("2026-11-30T12:00:00Z") };
  const why = (s: string, o: Partial<AutoOrder> = old, given = false, p: Partial<AutoPart> = {}) =>
    autoTextBlocker(makeCase({ proposedReply: s }), order(o), { parts: [part(p)], discountGiven: given, now: NOW });
  const t = { number: 13, autoSend: true, alwaysManual: false, deleted: false, approvedClean: 66 };

  it("sai com o último evento certo e a promessa de notícias", () => {
    assert.equal(why(DELAY), null);
    assert.equal(autoCaseBlocker(makeCase(), ctx({ template: t, classification: "amarelo" })), null);
  });
  it("retém sem promessa, com outra data ou com o código 20RIVA fora da regra", () => {
    assert.match(why(DELAY.replace("e la ricontatteremo non appena ci saranno novità", ""))!, /não promete/);
    assert.match(why(DELAY, old, false, { day: { day: 18, month: 12 } })!, /último evento/);
    assert.match(why(DELAY, old, true)!, /já foi dado/);
    assert.match(why(DELAY, {})!, /só se dá depois/);
    assert.match(why(DELAY.replace("Per il disagio", "Valuteremo il rimborso. Per il disagio"))!, /rimbors/);
  });
  it("tem as mesmas exceções do n.º 1", () => {
    const x = { template: t, classification: "amarelo" };
    assert.match(autoCaseBlocker(makeCase(), ctx({ ...x, own: text({ customerText: "Voglio annullare" }) }))!, /cancelamento/);
    assert.match(autoCaseBlocker(makeCase(), ctx({ ...x, own: text({ threat: true }) }))!, /ameaça/);
    assert.match(autoCaseBlocker(makeCase(), ctx({ ...x, hasCompensation: true }))!, /compensação/);
    assert.match(autoCaseBlocker(makeCase(), ctx({ ...x, hasPfDispute: true }))!, /disputa/);
    assert.match(autoOrderBlocker(makeCase(), order({ createdAt: new Date("2026-11-10T12:00:00Z") }), NOW, 13)!, /30 dias/);
    assert.equal(autoOrderBlocker(makeCase(), order(old), NOW, 13), null);
  });
});

const thread = (over: Partial<Thread> = {}): Thread => ({
  received: [
    { folder: "Por aprovar", uid: 7, date: new Date("2026-12-18T08:01:00Z"), messageId: "<a1@x>", references: [], subject: "Ordine", text: "Quando arriva?" },
  ],
  sent: [],
  ...over,
});
const mail = (texts: string[], complete = true): CustomerMail => ({
  complete,
  emails: texts.map((t) => ({ date: new Date("2026-12-10T08:00:00Z"), subject: "Ordine", text: t })),
});

describe("autoMailBlocker", () => {
  const why = (t: Thread, m: CustomerMail, x: Partial<AutoContext> = {}) => autoMailBlocker(makeCase(), ctx(x), t, m, order());
  it("lê todos os emails do cliente, também os antigos", () => {
    assert.equal(why(thread(), mail(["Quando arriva?"])), null);
    assert.match(why(thread(), mail(["Quando arriva?", "Vorrei annullare l'ordine"]))!, /cancelamento/);
    assert.match(why(thread(), { complete: true, emails: [{ date: NOW, subject: "Annullamento ordine", text: "grazie" }] })!, /cancelamento/);
    assert.match(why(thread(), mail(["Quando arriva?"], false))!, /todos os emails/);
    assert.match(why(thread(), mail([]))!, /todos os emails/);
    assert.match(why(thread({ received: [] }), mail(["x"]))!, /não escreveu/);
  });
  it("não repete a resposta, mas cumpre um seguimento prometido", () => {
    const sent = (text: string) => [{ date: new Date("2026-12-18T09:00:00Z"), messageId: "<s>", text }];
    assert.match(why(thread({ sent: sent("Stiamo verificando") }), mail(["Quando arriva?"]))!, /já respondemos/);
    assert.equal(why(thread({ sent: sent("Stiamo verificando") }), mail(["Quando arriva?"]), { followUpOpen: true }), null);
    assert.match(why(thread({ sent: sent(`Codice ${TRACK}`) }), mail(["Quando arriva?"]), { followUpOpen: true })!, /já lhe demos/);
  });
});

describe("sendCaseReply sem aprovação", () => {
  const run = async (gate: Partial<AutoGate> | null, input: object = {}, over: Partial<SendCase> = {}) => {
    const log = { sends: 0, summary: "", reservedAuto: false as boolean | undefined };
    const deps: SendDeps = {
      loadCase: async () => makeCase(over),
      readThread: async () => thread(),
      sentByMessageId: async () => false,
      readOrder: async () => ({ openDispute: false, email: "rossi@example.com" }),
      reserve: async (c) => ((log.reservedAuto = c.auto), true),
      release: async () => {},
      send: async () => (log.sends++, { ok: true }),
      finish: async (_c, _m, _a, summary) => void (log.summary = summary),
      hasOpenMiaRequest: async () => false,
      tidy: async () => [],
      ...(gate ? { autoGate: async () => ({ templateNumber: 1, beforeMailbox: async () => null, withThread: async () => null, ...gate }) } : {}),
    };
    return { log, r: await sendCaseReply(deps, { caseId: "a1", auto: true, confirm: true, now: NOW, ...input }) };
  };
  it("sai e fica escrito que saiu sem aprovação", async () => {
    const { log, r } = await run({});
    assert.equal(r.sent, true, r.message);
    assert.equal(log.reservedAuto, true);
    assert.match(log.summary, /automaticamente, sem aprovação \(template #1\)/);
  });
  it("sem auto=true, um caso por aprovar continua a não sair", async () => {
    const { log, r } = await run({}, { auto: false });
    assert.match(r.message, /aprovação do Emanuel/);
    assert.equal(log.sends, 0);
  });
  it("qualquer motivo retém, e as confirmações de quem chama não contam", async () => {
    for (const gate of [null, { beforeMailbox: async () => "cancelamento" }, { withThread: async () => "cancelamento" }]) {
      const { log, r } = await run(gate, { checked: ["emails", "enviados", "nao_saiu", "endereco"] });
      assert.match(r.message, /RETIDO/);
      assert.equal(log.sends, 0);
    }
    const stuck = { stage: "a_enviar" as const, messageId: `<cs-a1-${makeCase().updatedAt!.getTime().toString(36)}@rivasylt.it>`, at: new Date("2026-12-18T12:00:00Z") };
    const { log, r } = await run({}, { checked: ["nao_saiu"] }, { sendState: stuck });
    assert.match(r.message, /não se sabe se o email saiu/);
    assert.equal(log.sends, 0);
  });
});

it("hasRisk não dispara com uma pergunta normal", () => {
  assert.equal(hasRisk("Buongiorno, vorrei sapere quando arriva il pacco"), false);
});
