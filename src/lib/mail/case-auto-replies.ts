/**
 * Envio sem aprovação dos templates com o visto «Pode seguir sozinho» que não falam do estado da encomenda
 * (pedido do Emanuel, 23/12/2026):
 *   n.º 7   devolução, 1.º contacto: pedir fotografias e motivo;
 *   n.º 18  cancelamento, 1.ª resposta: vamos verificar (4 h depois do email do cliente);
 *   n.º 5   cancelamento, 2.ª resposta: já não é possível cancelar (2 h 30 depois da 1.ª);
 *   n.º 49  morada com erro: pedir a morada completa.
 *
 * Tal como em case-auto-core.ts, aqui só se retém: ameaça, disputa, compensação, custo, outro assunto ou texto que
 * não seja o do template devolvem um motivo e a resposta fica «Para aprovar». Sem base de dados nem rede.
 * O que o cliente escreveu passa também por case-auto-topic.ts: só sai o que o template responde por si.
 */

import {
  asksCancel,
  autoTemplateBlocker,
  hasRisk,
  orderDigits,
  plain,
  rejectedSince,
  type AutoContext,
  type AutoOrder,
  type AutoPart,
  type CustomerMail,
} from "@/lib/mail/case-auto-core";
import { mailOffTopic, offTopic, topicOf } from "@/lib/mail/case-auto-topic";
import { fmt, lastKnownEmail, senderOf, type SendCase, type Thread } from "@/lib/mail/case-send-core";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Ficheiro 22, ponto 3b: a 1.ª resposta sai 4 h depois do email do cliente; a 2.ª, 2 h 30 depois da 1.ª. */
const FIRST_REPLY_WAIT = 4 * HOUR;
export const SECOND_REPLY_WAIT = 2.5 * HOUR;
/** Passado o prazo da política, quem quer cancelar queixa-se do atraso: a resposta é outra. */
const MAX_CANCEL_ORDER_DAYS = 15;
/** Prazo de devolução, contado da entrega. */
const RETURN_DAYS = 30;

const isCancel = (n: number) => n === 5 || n === 18;
export const isReplyTemplate = (n: number) => isCancel(n) || n === 7 || n === 49;

/** Quem cancela ou devolve fala do reembolso: isso é normal. Ameaças, queixas, insultos e contestações retêm. */
const REFUND = /rimbors\w*|soldi indietro|refund\w*|money back|(?:zu)?ruckerstatt\w*|erstatt\w*|geld zuruck|terugbetal\w*|geld terug|reembols\w*/g;
const isThreat = (s: string) => {
  const t = plain(s).replace(REFUND, " ");
  return hasRisk(t) || /\bcontest(?:o|er|iam|ed|ing)?\b/.test(t);
};
const PARTIAL_REFUND = /rimborso parziale|partial refund|teilerstatt|teilweise erstatt|gedeeltelijke terugbetal/;

const WANTS_CANCEL =
  /per (?:errore|sbaglio)|sbagli|erroneamente|togli|elimin|rimuov|scorpor|due volte|doppi|sol[oa] un|by mistake|accident|twice|only one|remove|versehentlich|aus versehen|doppelt|nur ein|per ongeluk|dubbel|vergissing|verwijder|maar een/;
/** Troca, morada, qualidade, devolução, crédito ou entrega: a resposta do cancelamento não chega (ponto 3b, iii). */
const CANCEL_OTHER =
  /sostitu|scambi|\bcambi(?!at\w+ idea)|modific\w* (?:l'|il |la |di )*(?:indirizz|tagli|color|misur)|indirizz|difett|qualit|credito (?:di|in|nel) negozio|\bbuono\b|\bres[oi]\b|restitu|tracci|quando|umtausch|adress|defekt|kaputt|gutschein|ruckgabe|rucksend|sendungs|\bwann\b|exchang|swap|address|quality|defect|broken|store credit|voucher|return|track|\bwhen\b|\bruil|omruil|adres|kwaliteit|kapot|tegoed|retour|wanneer/;

const WANTS_RETURN =
  /\bres[oi]\b|restitu|\brender\w*|rimandar|rispedir|rimbors|non conform|aspettativ|return|send (?:it|them|this) back|refund|ruckgabe|zuruck|erstatt|retour|terugstur|terugzend|terugbetal/;
const RETURN_OTHER =
  /sostitu|scambi|\bcambi(?:o|are|arlo|arla)\b|exchang|swap|umtausch|umzutausch|\bruil|omruil|annull|fattur|invoice|rechnung|factuur/;
const NOT_RECEIVED =
  /(?:non|mai|not|never|nicht|noch|niet) (?:\S+ ){0,4}(?:arrivat|ricevut|consegnat|received|arrived|delivered|erhalten|angekommen|geliefert|ontvangen|aangekomen|geleverd)/;
const HAS_PHOTOS = /\bfot|allegat|photo|picture|attach|\bbild|anhang|beigefugt|bijlage|bijgevoegd/;

/** Avisos da rotina que não são perguntas: «Envio simples à espera de um sim: é a 2.ª resposta de cancelamento, …». */
const SIMPLE_NOTE =
  /^Envio simples à espera de um sim: é a ([12])\.ª resposta de cancelamento, (?:devida desde as|só a partir das) \d{1,2}:\d{2}(?: UTC)?(?: de (?:hoje|ontem|\d{1,2}\/\d{1,2}))?\.(?: O cliente voltou a insistir às \d{1,2}:\d{2}\.)?$/;

function openQuestion(n: number, question: string): boolean {
  const q = question.replace(/\s+/g, " ").trim();
  if (!q) return false;
  const m = isCancel(n) ? SIMPLE_NOTE.exec(q) : null;
  return !m || m[1] !== (n === 18 ? "1" : "2");
}

/** Motivos que se veem só pela base de dados. */
export function replyCaseBlocker(c: SendCase, ctx: AutoContext, now: Date): string | null {
  const off = autoTemplateBlocker(c, ctx.template);
  if (off) return off;
  const n = ctx.template!.number;
  if (!isReplyTemplate(n)) return `o template #${n} não tem envio automático preparado.`;

  // Os casos do n.º 49 abrem-se sem classificação: ainda não há email do cliente.
  if (!["verde", "amarelo", ...(n === 49 ? [""] : [])].includes(ctx.classification)) return `a classificação é «${ctx.classification || "vazia"}».`;
  const types = isCancel(n) ? ["cancelamento"] : n === 7 ? ["devolucao", "qualidade"] : ["alteracao_morada"];
  if (!types.includes(ctx.own.issueType)) return `o tipo do caso («${ctx.own.issueType || "vazio"}») não é o deste template.`;
  if (ctx.own.threat || ctx.related.some((x) => x.threat)) return "há uma ameaça registada.";
  if (ctx.hasCompensation) return "o caso tem uma compensação.";
  if (ctx.hasPfDispute) return "o caso tem uma disputa na PrimeFlow.";
  if (c.attachments.length) return "a resposta tem anexos.";
  if (openQuestion(n, ctx.decisionQuestion)) return "há uma pergunta para o Emanuel.";
  if (ctx.managerNote.trim()) return "há uma nota do Emanuel.";
  if ([ctx.own, ...ctx.related].some((x) => isThreat(x.customerText))) return "o cliente ameaçou, contestou ou fez uma queixa.";
  if (orderDigits(c.orderNumber).length !== 1) return "o caso não tem exatamente uma encomenda.";
  const known = lastKnownEmail(c);
  if (rejectedSince(c, known)) return "a proposta foi rejeitada depois do último email do cliente.";

  const last = plain(ctx.lastEmail);
  if (n === 49) {
    if (last.trim() || ctx.own.customerText.trim()) return "o cliente já escreveu: a resposta não é este pedido.";
    const twin = ctx.related.some((x) => x.issueType === "alteracao_morada" && orderDigits(x.orderNumber).includes(orderDigits(c.orderNumber)[0]));
    return twin ? "há outro caso de morada desta encomenda." : null;
  }

  if (!last.trim() || !ctx.lastOriginal.trim()) return "falta o texto do último email do cliente.";
  if (Number.isNaN(known)) return "não se sabe a data do último email do cliente.";
  if (PARTIAL_REFUND.test(last)) return "o cliente fala de um reembolso parcial.";
  if (n === 7) {
    if (asksCancel(ctx.lastEmail)) return "o último email do cliente fala de cancelamento.";
    if (RETURN_OTHER.test(last)) return "o último email do cliente fala também de outro assunto.";
    if (NOT_RECEIVED.test(last)) return "o cliente diz que ainda não recebeu.";
    if (!WANTS_RETURN.test(last)) return "não é claro que o último email peça uma devolução.";
    if (ctx.hasPhotos || HAS_PHOTOS.test(last)) return "o cliente já mandou ou fala de fotografias.";
    return offTopic(ctx.lastOriginal, "return", c);
  }
  if (!asksCancel(ctx.own.customerText) && !WANTS_CANCEL.test(plain(ctx.own.customerText))) return "não é claro que o cliente peça o cancelamento.";
  if (CANCEL_OTHER.test(last)) return "o último email do cliente fala também de outro assunto.";
  if (n === 18 && now.getTime() < known + FIRST_REPLY_WAIT) {
    return `a 1.ª resposta só sai 4 h depois do email do cliente, a partir de ${fmt(new Date(known + FIRST_REPLY_WAIT))}.`;
  }
  if (n === 5 && c.cancelSecondDueAt && new Date(c.cancelSecondDueAt).getTime() > now.getTime()) {
    return `a hora mínima da segunda resposta de cancelamento é ${fmt(c.cancelSecondDueAt)}.`;
  }
  return offTopic(ctx.lastOriginal, "cancel", c);
}

const DELIVERED = /^(?:fulfilled|delivered)$/i;

/** A encomenda, lida agora no Shopify, e a entrega, lida na PrimeFlow. */
export function replyOrderBlocker(c: SendCase, n: number, o: AutoOrder | null, parts: AutoPart[] | null, now: Date): string | null {
  if (!o) return "não foi possível ler a encomenda no Shopify.";
  if (o.name.replace("#", "") !== orderDigits(c.orderNumber)[0]) return "a encomenda lida no Shopify é outra.";
  if (o.email.trim().toLowerCase() !== c.customerEmail.trim().toLowerCase()) return "o email do caso não é o da encomenda.";
  if (o.cancelled) return "a encomenda está cancelada no Shopify.";
  if (o.refunded) return "a encomenda tem um reembolso.";
  if (o.anyDispute) return "a encomenda tem uma disputa.";

  if (n === 49) {
    if (o.fulfillmentStatus !== "UNFULFILLED" || o.fulfillments.length) return "a encomenda já não está por expedir.";
    if (!o.address) return "não foi possível ler a morada no Shopify.";
    if (o.address.asked) return "o Shopify já mandou um pedido de confirmação da morada.";
    return o.address.warning ? null : "o Shopify já não tem aviso na morada.";
  }
  if (isCancel(n)) {
    if (now.getTime() - o.createdAt.getTime() > MAX_CANCEL_ORDER_DAYS * DAY) return `a encomenda tem mais de ${MAX_CANCEL_ORDER_DAYS} dias.`;
    if (!o.fulfillments.length) return null;
    if (!parts?.length) return "não foi possível ler o estado da entrega na PrimeFlow.";
    return parts.some((p) => DELIVERED.test(p.status.trim())) ? "a encomenda já foi entregue." : null;
  }
  if (!parts?.length) return "não foi possível ler o estado da entrega na PrimeFlow.";
  if (o.fulfillmentStatus !== "FULFILLED" || parts.some((p) => !DELIVERED.test(p.status.trim()))) return "a encomenda ainda não foi toda entregue.";
  const known = lastKnownEmail(c);
  if (parts.some((p) => !p.event || known - p.event.getTime() > RETURN_DAYS * DAY)) return `não se confirma que o pedido chegou nos ${RETURN_DAYS} dias depois da entrega.`;
  return null;
}

/* ---------------------------------- Texto ---------------------------------- */

/** Uma peça da encomenda: «uno dei due maglioni», «il secondo articolo». Nunca mais do que um nome. */
const PIECE: Record<string, string> = {
  IT: "(?:uno dei due [a-z]+|una delle due [a-z]+|uno degli articoli|una? [a-z]+|(?:il|la) second[oa] [a-z]+)",
  DE: "(?:(?:einen|eine|eines) der (?:beiden|zwei) [a-z]+|(?:den|die|das) zweiten? [a-z]+)",
  NL: "(?:een van de twee [a-z]+|(?:het|de) tweede [a-z]+)",
  EN: "(?:one of the two [a-z]+|the second [a-z]+)",
};
const GOODS: Record<string, string> = {
  IT: "(?:dell'articolo ricevuto|degli articoli ricevuti|(?:del|della|dei|delle|dello|degli) [a-z]+ ricevut[oaie])",
  DE: "(?:des erhaltenen artikels|der erhaltenen [a-z]+|(?:des|der) [a-z]+, (?:den|die|das) sie erhalten haben)",
  NL: "(?:van (?:het|de) ontvangen [a-z]+)",
  EN: "of the (?:[a-z]+ (?:that )?you (?:have )?received|received [a-z]+)",
};

/** `must`: tem de lá estar. `may`: pode lá estar. Qualquer outra frase retém. #n é o número da encomenda. */
type Sentences = { must: string[]; may: string[] };

const POLITE: Record<string, string[]> = {
  IT: [
    "la ringraziamo per (?:il suo messaggio|i suoi messaggi|la sua (?:risposta|email|pazienza)|averci (?:contattato|scritto))(?: e ci scusiamo per (?:averle risposto solo ora|il ritardo nella risposta))?",
    "abbiamo ricevuto (?:il suo messaggio|i suoi messaggi)",
    "(?:restiamo|rimaniamo) a (?:(?:sua|vostra) )?(?:completa )?disposizione",
  ],
  DE: [
    "(?:vielen dank|wir danken ihnen) fur ihre (?:nachricht|nachrichten|antwort|geduld)",
    "(?:wir stehen ihnen (?:gerne )?zur verfugung|bei fragen stehen wir ihnen gerne zur verfugung)",
  ],
  NL: ["(?:hartelijk )?(?:bedankt|dank) voor uw (?:bericht|berichten|reactie|geduld)", "(?:wij|we) staan (?:graag )?tot uw beschikking"],
  EN: [
    "thank you for (?:your (?:message|messages|reply|email|patience)|getting in touch|contacting us)",
    "we remain at your disposal",
    "please do not hesitate to contact us",
  ],
};

const TEXTS: Record<number, Record<string, Sentences>> = {
  18: {
    IT: {
      must: [
        `abbiamo preso nota della sua richiesta (?:relativa all'ordine #n|di (?:annullare|cancellare) l'ordine #n|di (?:annullare|cancellare|togliere|eliminare) ${PIECE.IT} (?:dell|dall)'ordine #n) e stiamo verificando(?: la situazione| la sua richiesta)?`,
        "(?:torneremo a scriverle|la ricontatteremo|le scriveremo|la aggiorneremo) (?:non )?appena possibile",
      ],
      may: [],
    },
    DE: {
      must: [
        "wir haben ihre anfrage (?:zur|zu ihrer) bestellung #n (?:notiert|erhalten|aufgenommen) und prufen (?:derzeit )?(?:die situation|den sachverhalt|ihr anliegen)",
        "wir melden uns (?:so bald wie moglich|sobald wie moglich|schnellstmoglich)(?: wieder)?(?: bei ihnen)?",
      ],
      may: [],
    },
    NL: {
      must: [
        "(?:wij|we) hebben uw verzoek over (?:uw )?bestelling #n (?:genoteerd|ontvangen) en (?:controleren|onderzoeken) de situatie",
        "(?:wij|we) nemen zo snel mogelijk (?:weer |opnieuw )?contact met u op",
      ],
      may: [],
    },
    EN: {
      must: [
        `we have (?:taken note of|noted) your request (?:regarding|about|to cancel|to cancel ${PIECE.EN} (?:from|in)) (?:your )?order #n and (?:we )?are (?:looking into|checking) (?:it|the situation|this)`,
        "we will (?:contact you again|get back to you|be in touch(?: again)?|write to you again) as soon as possible",
      ],
      may: [],
    },
  },
  5: {
    IT: {
      must: [
        `(?:purtroppo |la informiamo che |le comunichiamo che )?(?:il suo |l')ordine #n e gia stato (?:elaborato|processato) e non e (?:piu )?possibile (?:annullarlo|cancellarlo|(?:annullare|cancellare|togliere) ${PIECE.IT})`,
        "(?:dopo averlo ricevuto|una volta ricevuto), potra (?:restituirlo|restituire (?:l'articolo|gli articoli|(?:il|la) [a-z]+)(?: in piu)?) entro 30 giorni(?: dal ricevimento)?, secondo la nostra politica(?: di reso)?",
      ],
      may: ["abbiamo verificato la sua richiesta"],
    },
    DE: {
      must: [
        `(?:leider wurde |wir mochten sie informieren, dass )?(?:ihre|die) bestellung #n (?:wurde )?bereits bearbeitet(?: wurde)? und kann (?:daher )?nicht mehr storniert werden`,
        "nach (?:erhalt|dem erhalt) konnen sie (?:den artikel|die artikel|sie) innerhalb von 30 tagen(?: gemass unserer (?:ruckgaberichtlinie|ruckgabebedingungen))? zuruckgeben|nach (?:erhalt|dem erhalt) konnen sie (?:den artikel|die artikel|sie) innerhalb von 30 tagen zuruckgeben, gemass unserer (?:ruckgaberichtlinie|ruckgabebedingungen)",
      ],
      may: ["wir haben ihre anfrage gepruft"],
    },
    NL: {
      must: [
        "(?:helaas is |wij laten u weten dat )?(?:uw )?bestelling #n (?:is )?al verwerkt(?: is)? en kan niet meer (?:worden )?geannuleerd(?: worden)?",
        "na ontvangst kunt u (?:het artikel|de artikelen|deze) binnen 30 dagen retourneren, volgens ons retourbeleid",
      ],
      may: ["(?:wij|we) hebben uw verzoek gecontroleerd"],
    },
    EN: {
      must: [
        `(?:unfortunately, |we would like to inform you that |please note that )?(?:your )?order #n has already been processed and (?:it )?can no longer be cancelled`,
        "once you (?:have received|receive) it, you (?:can|may) return (?:it|the items?) within 30 days,? (?:in accordance with|according to|under) our (?:return|returns|refund) policy",
      ],
      may: ["we have (?:checked|looked into) your request"],
    },
  },
  // Sem «lamentamos que não tenha correspondido às expectativas»: só se diz a quem se queixa do artigo, e esses ficam para aprovação.
  7: {
    IT: {
      must: [
        `(?:per poter (?:valutare|analizzare) (?:la sua richiesta|la sua segnalazione|la situazione)(?: relativa all'ordine #n)?, |per poterla aiutare(?: al meglio)?, )?(?:le chiediamo di|la preghiamo di|potrebbe gentilmente) inviarci alcune fotografie ${GOODS.IT}(?: con l'ordine #n)?(?:,? \\(?fuori dalla confezione\\)?,?)?(?: e di indicarci il motivo(?: del reso| della restituzione| della richiesta)?(?: per ciascuno)?)?`,
      ],
      may: [
        "(?:dopo averle ricevute|appena le riceveremo|appena le riceviamo), le (?:scriveremo|indicheremo) come procedere",
        "puo (?:allegarle rispondendo|rispondere direttamente) a questa email",
      ],
    },
    DE: {
      must: [
        `(?:um ihre anfrage zu(?:r)? bestellung #n prufen zu konnen, bitten wir sie, uns|bitte senden sie uns zu ihrer bestellung #n) einige fotos ${GOODS.DE}(?: \\(?ohne verpackung\\)?| \\(?ausserhalb der verpackung\\)?)?(?: zu senden)?(?: und uns den grund (?:mitzuteilen|zu nennen))?`,
      ],
      may: [],
    },
    NL: {
      must: [
        `om uw verzoek over bestelling #n te kunnen beoordelen, (?:vragen wij u|verzoeken wij u) (?:ons )?enkele foto's ${GOODS.NL}(?: \\(?buiten de verpakking\\)?)? (?:te sturen|naar ons te sturen)(?: en (?:ons )?de reden (?:te vermelden|te laten weten))?`,
      ],
      may: [],
    },
    EN: {
      must: [
        `(?:so that we can|to help us|in order to) (?:look into|assess|review) your request (?:regarding|about) (?:your )?order #n, (?:could you please|please) send us (?:a few|some) photos ${GOODS.EN}(?:,? \\(?(?:taken )?out of (?:the|its) packaging\\)?,?)?(?:,? and (?:tell us|let us know) the reason(?: for (?:the|your) return)?)?`,
      ],
      may: ["once we (?:have received|receive) them, we will let you know how to proceed"],
    },
  },
};

/** n.º 49: o texto é fixo, por loja (ficheiro 09, «Encomenda parada por morada com erro»). */
const ADDRESS_IT = "abbiamo riscontrato un'irregolarita nel tuo indirizzo di consegna. ti preghiamo di inviarci il tuo indirizzo completo. buona settimana e buoni acquisti,";
const ADDRESS_TEXT: Record<string, string> = {
  "rivasylt-it": `${ADDRESS_IT} rivasylt di giovanna`,
  "essenza-vera": `${ADDRESS_IT} essenza vera`,
  "rivasylt-de": "wir haben eine unstimmigkeit in ihrer lieferadresse festgestellt. bitte senden sie uns ihre vollstandige adresse. eine schone woche und viel freude beim einkaufen, rivasylt",
  "monique-amsterdam": "we hebben een onregelmatigheid in je bezorgadres vastgesteld. wil je ons je volledige adres sturen? een fijne week en veel winkelplezier, monique amsterdam",
  "marlow-and-co": "we have noticed an irregularity in your delivery address. please send us your full address. have a lovely week and happy shopping, marlow & co",
};

const POLICY_HOST: Record<string, string[]> = {
  "rivasylt-it": ["riva-sylt.it"],
  "rivasylt-de": ["riva-sylt.it", "rivasylt.de"],
  "essenza-vera": ["essenzavera.it"],
  "marlow-and-co": ["marlowandco.uk"],
  "monique-amsterdam": ["moniqueamsterdam.nl"],
};

const GREETING =
  /^(?:gentile|gentilissim[oa]|egregio|buongiorno|buonasera|buon pomeriggio|salve|car[oa]|ciao|sehr geehrter?|liebe[r]?|hallo|guten (?:tag|morgen|abend)|beste|geachte|goede(?:morgen|middag|navond|ndag)|dear|hello|hi|good (?:morning|afternoon|evening))\b[^.!?:;\d]*,$/;
/** «Sig.», «Sig.ra», «Mr.»: o ponto não acaba a frase. */
const TITLE = /\b(?:sig(?:\.ra|\.na|ra)?|dott(?:\.ssa)?|geom|ing|avv|mrs?|ms|dr|hr|fr|dhr|mevr)\./g;
const FAREWELL = /^(?:(?:cordiali|distinti) saluti|mit freundlichen gru(?:ss|b)en|met vriendelijke groet(?:en)?|(?:kind|best) regards|yours sincerely),?$/;

const tidy = (s: string) => plain(s.replace(/ß/g, "ss")).trim();

/** O texto tem de ser o do template: cada frase é uma das previstas, no idioma do caso. */
export function replyTextBlocker(c: SendCase, n: number): string | null {
  const lines = c.proposedReply.replace(/\r/g, "").split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4 || lines[0].length > 60 || !GREETING.test(tidy(lines[0]).replace(TITLE, ""))) return "o texto não começa só pela saudação.";
  if (n === 49) return tidy(lines.slice(1).join(" ")) === ADDRESS_TEXT[c.store] ? null : "o texto não é o do template da morada.";

  const lang = c.language.slice(0, 2).toUpperCase();
  const known = TEXTS[n]?.[lang];
  if (!known) return `o idioma «${c.language}» não está preparado para envio automático.`;
  const sign = lines[lines.length - 1];
  if (!FAREWELL.test(tidy(lines[lines.length - 2])) || sign.length > 60 || !senderOf(c.store)?.signature.test(sign)) return "o texto não acaba com a assinatura da loja.";

  const orderNo = orderDigits(c.orderNumber)[0] ?? "";
  let body = lines.slice(1, -2).join("\n");
  if (!orderNo || !new RegExp(`#${orderNo}\\b`).test(body)) return "o texto não tem o número da encomenda.";
  body = body.replace(new RegExp(`#${orderNo}\\b`, "g"), "#n");

  const links = body.match(/(?:https?:\/\/|www\.)[^\s)]+/gi) ?? [];
  const policy = (POLICY_HOST[c.store] ?? []).map((h) => `https://${h}/policies/refund-policy`);
  if (links.some((l) => n !== 5 || !policy.includes(l.replace(/[.,;:]+$/, "")))) return "o texto tem uma ligação que não é a da política de devolução da loja.";
  if (n === 5 && links.length !== 1) return "o texto não tem a ligação da política de devolução.";
  body = body.replace(/:?\s*(?:https?:\/\/|www\.)[^\s)]+/gi, ". ");

  const sentences = body
    .split(/[.!?]+(?=\s|$)|\n/)
    .map(tidy)
    .filter(Boolean);
  const one = (r: string) => new RegExp(`^(?:${r})$`);
  const odd = sentences.find((s) => ![...known.must, ...known.may, ...POLITE[lang]].some((r) => one(r).test(s)));
  if (odd) return `o texto tem uma frase que não é do template («${odd.slice(0, 60)}»).`;
  if (known.must.some((r) => sentences.filter((s) => one(r).test(s)).length !== 1)) return "falta ao texto uma parte do template, ou está repetida.";
  return null;
}

/* ------------------------------- Caixa de email ------------------------------- */

const VERIFYING = /stiamo (?:verificando|controllando)|prufen|controleren|onderzoeken|(?:are|re) (?:looking into|checking)/;
const PROCESSED = /gia stato (?:elaborato|processato)|bereits bearbeitet|al verwerkt|already been processed/;
const ASKED_PHOTOS = /fotografi|\bfoto|photo/;
const ASKED_ADDRESS = /indirizzo|adress|adres|address/;

/** Os emails trocados: o que já lhe dissemos e tudo o que o cliente escreveu, em todas as pastas. */
export function replyMailBlocker(c: SendCase, n: number, t: Thread, mail: CustomerMail, now: Date): string | null {
  const sent = [...t.sent].sort((a, b) => a.date.getTime() - b.date.getTime());
  if (!mail.complete) return "não foi possível ler todos os emails do cliente.";
  if (n === 49) {
    if (t.received.length || mail.emails.length) return "o cliente já escreveu para a caixa: a resposta não é este pedido.";
    return sent.some((s) => ASKED_ADDRESS.test(tidy(s.text))) ? "já lhe pedimos a morada." : null;
  }

  if (!t.received.length || !mail.emails.length) return "o cliente não escreveu para esta caixa.";
  if (mail.emails.some((m) => isThreat(`${m.subject}\n${m.text}`))) return "o cliente ameaçou, contestou ou fez uma queixa.";
  const last = Math.max(...t.received.map((m) => m.date.getTime()));
  const orderNo = orderDigits(c.orderNumber)[0] ?? "";
  // A mesma encomenda: ou o nosso email tem o número, ou não tem nenhum.
  const about = (text: string) => text.includes(orderNo) || !/#\d{3,}/.test(text);

  // O que o cliente escreveu depois do nosso email anterior; no n.º 5, a 1.ª resposta só disse que íamos verificar.
  const other = (after: number) => mailOffTopic(mail, topicOf(n), c, after);
  const lastSent = sent.at(-1)?.date.getTime() ?? 0;

  if (n === 7) {
    if (sent.some((s) => ASKED_PHOTOS.test(tidy(s.text)))) return "já lhe pedimos ou falámos de fotografias.";
    return lastSent > last ? "já respondemos ao último email do cliente." : other(lastSent);
  }
  if (sent.some((s) => PROCESSED.test(tidy(s.text)) && about(s.text))) return "já lhe dissemos que não é possível cancelar.";
  const first = sent.find((s) => VERIFYING.test(tidy(s.text)) && s.text.includes(orderNo));
  if (n === 18) {
    if (first) return "a 1.ª resposta já saiu.";
    if (now.getTime() < last + FIRST_REPLY_WAIT) return `a 1.ª resposta só sai 4 h depois do email do cliente, a partir de ${fmt(new Date(last + FIRST_REPLY_WAIT))}.`;
    return lastSent > last ? "já respondemos ao último email do cliente." : other(lastSent);
  }
  if (!first) return "a 1.ª resposta de cancelamento não está em Enviados.";
  if (now.getTime() < first.date.getTime() + SECOND_REPLY_WAIT) return `a 2.ª resposta só sai 2 h 30 depois da 1.ª, a partir de ${fmt(new Date(first.date.getTime() + SECOND_REPLY_WAIT))}.`;
  if (lastSent > first.date.getTime()) return "já saiu outro email depois da 1.ª resposta.";
  return other(sent[sent.indexOf(first) - 1]?.date.getTime() ?? 0);
}
