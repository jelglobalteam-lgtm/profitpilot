/**
 * O template responde, por si, a tudo o que o cliente escreveu? (decisão do Emanuel, 23/12/2026: um template não se
 * usa por inteiro quando o cliente pergunta outra coisa, por exemplo pelo rastreio ou por outra cor.)
 *
 * Não se procuram assuntos proibidos, porque a lista nunca fica completa: só passa o que se conhece. O email inteiro
 * tem de ser uma sequência de frases conhecidas: o pedido a que o template responde, ou cortesia. Palavras soltas não
 * chegam, porque com palavras comuns também se pede outra coisa («ho ordinato il 38 ma volevo il 39»). O que não se
 * reconhece fica «Para aprovar», para a resposta ser adaptada. Sem base de dados nem rede.
 *
 * Ao acrescentar uma frase: ela tem de querer dizer sempre o mesmo, ao lado de qualquer outra desta lista.
 */

import { orderDigits, plain, type CustomerMail } from "@/lib/mail/case-auto-core";
import type { SentMessage } from "@/lib/mail/case-send-core";

/** Cancelar, devolver ou saber da encomenda. */
export type Topic = "cancel" | "return" | "status";
export const topicOf = (template: number): Topic => (template === 7 ? "return" : template === 5 || template === 18 ? "cancel" : "status");

type Lang = "IT" | "DE" | "NL" | "EN";

/* As frases comparam-se já sem acentos, pontuação nem apóstrofos, em minúsculas; «#n» é o número da encomenda. */

const IT_N = "(?:(?:n|nr|num|numero) )?#n";
const IT_O = `(?:(?:il |l |lo |un |questo |quest |mio |suddetto )*(?:ordine|acquisto)(?: in oggetto)?(?: ${IT_N}(?: (?:effettuato |fatto )?(?:del|il|in data) #d)?)?|${IT_N})`;
const IT_OF = `(?:d(?:i|el|ell|ello)|al|all|per l|per il|relativo al|relativo all) ${IT_O}`;
const IT_GOODS = "(?:l articolo|gli articoli|il prodotto|i prodotti|la merce|il capo|i capi|il maglione|i maglioni|la giacca|le giacche|il giubbotto|il cappotto|i pantaloni|le scarpe|gli stivali)";
const IT_ONE = "(?:articolo|prodotto|capo|maglione|giacca|giubbotto|giaccone|cappotto|pantalone)";
const IT_MANY = "(?:articoli|prodotti|capi|maglioni|giacche|giubbotti|giacconi|cappotti|pantaloni)";
const IT_WANT = "vorrei|vorremmo|voglio|vogliamo|desidero|desidererei|desideriamo|chiedo|chiediamo|vi chiedo|le chiedo|richiedo|volevo|posso|possiamo|potrei|e possibile|sarebbe possibile|come posso|come faccio|ho bisogno|avrei bisogno";
const itAsk = (verbs: string) =>
  `(?:(?:${verbs})(?: (?:gentilmente|cortesemente|per favore|per cortesia))*(?: (?:di|a|ad))?(?: (?:chiedere|richiedere|richiedervi|chiedervi))? )`;
/** Na devolução não se pergunta se «podem» ou se «deve» devolver: isso é outra pergunta. */
const IT_ASK = itAsk(IT_WANT);
const IT_ASK_YOU = itAsk(`${IT_WANT}|prego|vi prego|potete|potreste`);
const IT_ERR = "(?:per errore|per sbaglio|erroneamente|involontariamente|per un mio errore|per un errore|per mio errore)";

const DE_O = "(?:(?:meine |die |diese |der |meiner |dieser )*bestellung(?: (?:nr |nummer )?#n)?|#n)";
const NL_O = "(?:(?:mijn |de |deze )*bestelling(?: (?:nr |nummer )?#n)?|#n)";
const EN_O = "(?:(?:my |the |this )*order(?: (?:no |number )?#n)?|#n)";
const DE_GOODS = "(?:den artikel|die artikel|die ware|die jacke|den mantel|den pullover|die hose|die schuhe|die stiefel|die bestellung)";
const NL_GOODS = "(?:het artikel|de artikelen|de jas|de trui|de broek|de schoenen|de laarzen|de bestelling)";
const EN_GOODS = "(?:the |my |this )(?:item|items|product|jacket|coat|jumper|sweater|trousers|shoes|boots|order)";

/** Cortesia: não pede nada e não muda o sentido do resto. */
const POLITE: Record<Lang, string[]> = {
  IT: [
    "buon ?giorno|buona ?sera|buon pomeriggio|buona giornata|buona serata|salve|ciao|gentili signori|gentile servizio clienti|spett le(?: ditta)?",
    "grazie(?: mille| tante| infinite| in anticipo| anticipatamente)?(?: e)?|(?:vi |la )?ringrazio(?: (?:molto|anticipatamente|in anticipo))?",
    "(?:cordiali |distinti |tanti )?saluti|cordialmente|un saluto",
    "per favore|per cortesia|cortesemente|gentilmente|prego|scusate(?:mi)?(?: (?:per )?il disturbo)?|mi scuso(?: per il disturbo)?",
    "(?:resto |restiamo |rimango )?(?:in )?attes?(?:a|o)(?: di)?(?: una?| un)?(?: (?:vostr[oa]|vs))?(?: (?:cortese|gentile))? (?:riscontro|risposta|conferma)",
    "(?:e )?fatemi sapere",
  ],
  DE: [
    "hallo|guten (?:tag|morgen|abend)|sehr geehrte damen und herren|liebes team",
    "(?:vielen |besten )?dank(?: im voraus)?|danke(?: schon)?|bitte",
    "(?:mit )?(?:freundlichen|vielen|besten) grussen|(?:viele|beste|freundliche) grusse|mfg",
    "ich (?:bitte um|warte auf) (?:eine |ihre )?(?:antwort|ruckmeldung|bestatigung)",
  ],
  NL: [
    "hallo|hoi|goede(?:morgen|middag|navond|ndag)|beste|geachte heer mevrouw",
    "(?:alvast |hartelijk )?(?:bedankt|dank(?: u(?: wel)?)?)|alstublieft|graag",
    "(?:met )?vriendelijke groet(?:en)?|groet(?:en|jes)|mvg",
    "ik (?:hoor graag van u|wacht op uw (?:antwoord|reactie|bevestiging))",
  ],
  EN: [
    "hello|hi|dear sir(?: or)? madam|good (?:morning|afternoon|evening)|dear (?:team|customer service)",
    "(?:many )?thanks(?: (?:in advance|very much))?|thank you(?: (?:in advance|very much|so much))?|please|kindly",
    "(?:kind |best |warm )?regards|yours sincerely|yours faithfully",
    "(?:i )?look forward to (?:hearing from you|your reply)|please (?:let me know|confirm)",
  ],
};

const REQUEST: Record<Lang, Record<Topic, string[]>> = {
  IT: {
    cancel: [
      `(?:e )?${IT_ASK_YOU}?(?:annullare|cancellare|stornare|disdire|annullate|cancellate)(?: ${IT_O})?`,
      `(?:e )?${IT_ASK_YOU}?(?:l |la |lo )?(?:annullamento|cancellazione|storno)(?: ${IT_OF})?`,
      `(?:e )?${IT_ASK_YOU}?(?:annullarlo|cancellarlo)`,
      `(?:con |e (?:il )?|e di )?(?:(?:vorrei|voglio|chiedo|richiedo|avere|ricevere|ottenere) )?(?:il |un )?(?:relativo |successivo )?rimborso(?: ${IT_OF}| di (?:un|uno|una|1)(?: (?:dei|delle) due)?(?: ${IT_ONE}| ${IT_MANY})?)?`,
      `(?:e )?rimborsate(?:mi)? l importo(?: sulla carta(?: di credito)?)?`,
      `(?:perche )?(?:ho fatto (?:un|l) ordine|ho ordinato) ${IT_ERR}`,
      `(?:perche |in quanto )?(?:${IT_ERR} )?(?:ho|abbiamo) (?:ordinato|acquistato|comprato|preso|fatto)(?: ${IT_ERR})? (?:(?:due|2) (?:stessi |stesse )?${IT_MANY}(?: di ${IT_ONE})?(?: (?:uguali|identic[ih]e?))?)(?: ${IT_ERR})?`,
      `${IT_ERR} ne ho (?:ordinat[ie]|acquistat[ie]|pres[ie]) (?:due|2)`,
      `(?:e )?${IT_ASK_YOU}?(?:togliere|eliminare|annullare|cancellare|togliete|eliminate|annullate|cancellate) (?:un|uno|una|1)(?: (?:dei due|delle due))?(?: ${IT_ONE}| ${IT_MANY})?(?: in piu)?(?: prima (?:che venga spedito|della spedizione))?`,
      "se possibile",
    ],
    return: [
      `(?:e )?${IT_ASK}(?:(?:fare|effettuare|avviare|richiedere|chiedere) )?(?:il |un |la )?(?:reso|restituzione|procedura di reso)(?: (?:d(?:el|ell|egli|ei|ella|elle|i)|per) (?:${IT_O}|(?:articolo|articoli|prodotto|prodotti|merce|giacca|maglione|cappotto)))?(?: d(?:el|ell) ${IT_O})?`,
      `(?:e )?${IT_ASK}(?:restituire|rendere)(?: (?:${IT_GOODS}|${IT_O}))?(?: d(?:el|ell) ${IT_O})?`,
      `(?:e )?${IT_ASK}(?:restituirlo|restituirla|restituirli|restituirle|renderlo|renderla|renderli|renderle)`,
      `(?:e |con )(?:di )?(?:avere |ricevere |ottenere |chiedo |richiedere )?(?:il |un )?(?:relativo )?rimborso`,
      "(?:e )?come (?:(?:posso |devo |dobbiamo )?(?:fare|procedere)|si (?:fa|procede)|funziona)(?: (?:per|con) (?:il reso|la restituzione))?",
      "(?:mi )?(?:potete|potreste|puo|potrebbe)(?: gentilmente| cortesemente)? (?:dare|darmi|indicare|indicarmi|inviarmi|dire|dirmi|spiegarmi) (?:le )?(?:indicazioni|istruzioni|la procedura|le modalita|come (?:fare|procedere|fare il reso))(?: (?:in merito|al riguardo|per il reso|per la restituzione))?",
      "(?:qual|quale) e la procedura(?: (?:di|per il) reso)?",
    ],
    status: [
      `(?:e )?(?:(?:vorrei|volevo|desidero|desideravo|posso|potrei|vorremmo) (?:sapere|avere|conoscere) |(?:mi )?(?:potete|potreste) (?:dire|dirmi) |chiedo )?(?:(?:dove|a che punto) (?:e|si trova|sta)|dov e)(?: adesso| ora)?(?: la consegna del)? (?:il |l |mio |questo )*(?:ordine|pacco|acquisto)(?: ${IT_N})?`,
      `(?:ma )?(?:e )?(?:(?:vorrei|volevo|desidero|posso|vorremmo) sapere |(?:mi )?(?:potete|potreste) (?:dire|dirmi) )?quando (?:arriva|arrivera|verra consegnato|sara consegnato|viene consegnato|ricevero|riceviamo)(?: (?:il |l |mio |questo )*(?:ordine|pacco|acquisto)(?: ${IT_N})?)?`,
      `(?:ma )?(?:il |l |mio )*(?:ordine|pacco)(?: ${IT_N})? quando arriva`,
      `(?:non ho|non abbiamo) ancora ricevuto (?:niente|nulla|(?:il |l |mio )*(?:ordine|pacco)(?: ${IT_N})?)`,
      `(?:ma )?(?:il |l |mio )*(?:ordine|pacco)(?: ${IT_N})? non e ancora arrivato`,
      `(?:vorrei|volevo|desidero) sapere se (?:il |l |mio )*(?:ordine|acquisto|pacco)(?: ${IT_N})? e (?:gia )?(?:stato |stata )?(?:spedito|partito)`,
      `(?:(?:vorrei|posso|potrei|vorremmo|chiedo|desidero|avrei bisogno)(?: di)?(?: avere)?|(?:mi )?(?:potete|potreste) dare|avete) (?:notizie|informazioni|aggiornamenti)(?: (?:sul|sull|sullo stato del|sullo stato dell|del|dell) (?:mio )?(?:ordine|pacco)(?: ${IT_N})?| al riguardo| in merito)?`,
      `(?:vorrei|posso|potrei) (?:sapere|avere|conoscere) (?:lo stato|(?:la )?data di consegna|il codice di (?:tracciamento|tracking|spedizione)|il tracking) (?:del|dell) (?:mio )?(?:ordine|pacco)(?: in oggetto)?(?: ${IT_N})?`,
    ],
  },
  DE: {
    cancel: [
      `(?:ich |wir )?(?:mochte|will|wurde gerne|mochten|wollen|kann ich|konnen sie|konnten sie)?(?: ich)?(?: bitte| gerne)?(?: ${DE_O})(?: bitte)? (?:stornieren|storniert haben)`,
      `(?:bitte )?stornieren sie (?:bitte )?${DE_O}`,
      `(?:ich bitte um )?(?:die )?stornierung ${DE_O}`,
      "(?:und )?(?:ich bitte um )?(?:die )?(?:erstattung|ruckerstattung)",
    ],
    return: [
      `(?:ich |wir )?(?:mochte|wurde gerne|mochten|will|wollen)(?: gerne)? ${DE_GOODS}(?: #n)? (?:zuruckgeben|zurucksenden|zuruckschicken|retournieren)`,
      "wie (?:muss|soll|kann) ich (?:vorgehen|das machen)|wie gehe ich vor|wie funktioniert die ruckgabe",
      "(?:und )?(?:ich bitte um )?(?:die )?ruckerstattung",
    ],
    status: [
      `wo (?:ist|bleibt|befindet sich) (?:meine|die) (?:bestellung|lieferung|sendung)(?: #n)?|wo (?:ist|bleibt) mein paket`,
      `wann (?:kommt|erhalte ich|bekomme ich) (?:(?:meine|die) (?:bestellung|lieferung|sendung)(?: #n)?(?: an)?|mein paket(?: an)?)`,
      `ich habe (?:(?:meine bestellung(?: #n)?|mein paket) noch nicht|noch nichts) erhalten`,
    ],
  },
  NL: {
    cancel: [
      `(?:ik |wij |we )?(?:wil|willen|zou|kan ik|kunt u|kunnen we)?(?: ik| graag)*(?: ${NL_O})(?: graag)? (?:annuleren|willen annuleren)`,
      `(?:graag )?annuleer ${NL_O}`,
      "(?:en )?(?:ik (?:wil|vraag) )?(?:graag )?(?:een |de )?terugbetaling",
    ],
    return: [
      `(?:ik |wij |we )?(?:wil|willen|zou)(?: ik| graag)* ${NL_GOODS}(?: #n)? (?:retourneren|terugsturen|terugzenden)`,
      "hoe (?:moet|kan) ik (?:dat|dit) doen|hoe werkt (?:dat|dit|het retourneren)",
    ],
    status: [
      `waar (?:is|blijft) (?:mijn (?:bestelling|pakket|zending)|de bestelling)(?: #n)?`,
      `wanneer (?:komt|ontvang ik) (?:mijn (?:bestelling|pakket|zending)|de bestelling)(?: #n)?(?: aan)?`,
      `ik heb (?:mijn (?:bestelling|pakket)(?: #n)? nog niet|nog niets) ontvangen`,
    ],
  },
  EN: {
    cancel: [
      `(?:(?:i|we) (?:would like|want|wish|need) to |can (?:you|i) |could (?:you|i) )?(?:please )?cancel ${EN_O}`,
      "(?:and )?(?:i would like |please |give me |i request )?(?:a |my )?(?:full )?refund(?: me)?",
      `i ordered (?:it )?by (?:mistake|accident)`,
    ],
    return: [
      `(?:(?:i|we) (?:would like|want|wish|need) to |can i |could i |how (?:do|can) i )(?:please )?return (?:${EN_GOODS}(?: (?:no |number )?#n)?|it|them|order #n)(?: for a (?:full )?refund)?`,
      "and (?:get |receive |have )?(?:a |my )?(?:full )?refund",
      "how (?:do|should|can) i (?:proceed|do (?:this|that|it))|(?:please )?(?:advise|tell me|let me know) how to (?:proceed|return (?:it|them))|what is the (?:return )?(?:procedure|process)",
    ],
    status: [
      `(?:(?:i would like to know|can you tell me|could you tell me|please tell me|please let me know) )?where (?:is )?(?:my |the )(?:order|parcel|package)(?: #n)?(?: is)?`,
      `(?:(?:i would like to know|can you tell me|could you tell me|please tell me|please let me know) )?when (?:will )?(?:it|(?:my |the )(?:order|parcel|package)(?: #n)?) (?:will )?(?:arrive|be delivered)`,
      `(?:i |we )?(?:have not|havent|haven t|still have not) (?:yet )?received (?:my |the )?(?:order|parcel|package|anything)(?: #n)?(?: yet)?`,
      `any (?:news|update)(?: (?:on|about) (?:my|the) (?:order|parcel)(?: #n)?)?`,
    ],
  },
};

/** O pedido em si: um email que só traz o motivo ou o reembolso («ho ordinato due volte», «il rimborso?») não chega. */
const CORE: Record<Topic, RegExp> = {
  cancel: /\b(?:annull|cancell?|storn|disdi|togli|elimin|widerruf|annul)/,
  return: /\b(?:reso\b|restitu|rende|zuruck|retour|ruckgabe|terug|return)/,
  status: /./,
};
/** «Annullate l'ordine?» pode ser uma queixa, e não um pedido: numa pergunta tem de se ver que ele o pede. */
const ASKS = /\b(?:potete|potreste|puo|posso|possiamo|potrei|possibile|vorrei|vorremmo|kann|konnen|konnten|mochte|kan|kunt|kunnen|can|could)\b/;
const asksWhether = (text: string) => (plain(text).match(/[^.!?]+\?/g) ?? []).some((q) => CORE.cancel.test(q) && !ASKS.test(q));
/** «Annullare la cancellazione»: quer manter a encomenda. */
const UNDO = /\b(?:annull|cancell|storn|disdi)\w* (?:l |la |lo |il |un )?(?:annullamento|cancellazione|storno|rimborso)\b/;
/** Um pedido simples é curto; assim também não se perde tempo com um texto enorme. */
const MAX_TEXT = 3000;
/** Dois tipos de artigo no mesmo pedido: não se sabe de qual se fala. */
const GOODS = [/\bmagli|pullover|\btrui\b|jumper|sweater/, /\bgiacc|\bjacke|\bjas\b|jacket/, /\bgiubb/, /\bcappott|\bmantel|\bcoat/, /\bpantalon|\bhose\b|\bbroek|trousers/, /\bscarp|\bschuh|schoen|\bshoes/, /\bstival|stiefel|laarzen|\bboots/];

const compiled = new Map<string, RegExp[]>();
function phrases(lang: Lang, topic: Topic | null): RegExp[] {
  const key = `${lang}:${topic}`;
  let list = compiled.get(key);
  if (!list) {
    // Cada alternativa por si: assim experimenta-se mais do que uma leitura no mesmo ponto do texto.
    list = [...POLITE[lang], ...(topic ? REQUEST[lang][topic] : [])].map((p) => new RegExp(`(?:${p})(?= |$)`, "y"));
    compiled.set(key, list);
  }
  return list;
}

/** O texto inteiro é uma sequência de frases conhecidas? Devolve o ponto até onde se reconheceu. */
function reach(text: string, list: RegExp[]): number {
  const seen = new Set([0]);
  const todo = [0];
  let best = 0;
  while (todo.length) {
    const at = todo.pop()!;
    if (at >= text.length) return text.length;
    for (const re of list) {
      re.lastIndex = at;
      const m = re.exec(text);
      if (!m?.[0]) continue;
      const next = at + m[0].trimEnd().length + 1;
      if (next <= at + 1 || seen.has(next)) continue;
      seen.add(next);
      todo.push(next);
      best = Math.max(best, next);
    }
  }
  return best;
}

/** O que o formulário da loja escreve antes da mensagem; um campo que não se conhece retém. */
const FORM = /^\s*(?:hai ricevuto un nuovo messaggio dal modulo di contatto|you received a new message from your online store's contact form)/i;
const FORM_BODY = /^[ \t]*(?:commenta|commento|messaggio|comment|message|body)[ \t]*:[ \t]*$/im;
const FORM_FIELD = /^(?:prefisso internazionale|nome|email|numero di telefono|telefono|country code|name|phone(?: number)?)$/i;
/** «[22/12 13:21, formulário]» ou «23/12/2026 10:16 (formulário)»: a rotina separa assim vários emails. */
const STAMP =
  /^[ \t]*\[(?:\d{1,2}\/\d{1,2}(?:\/\d{2,4})?,? )?\d{1,2}:\d{2}(?:,? formul[aá]rio)?\]|^[ \t]*\d{1,2}\/\d{1,2}(?:\/\d{2,4})? \d{1,2}:\d{2}(?: \(formul[aá]rio\))?[ \t]*$/gim;
const DEVICE =
  /^[ \t]*(?:inviato da(?:l mio)?|sent from(?: my)?|gesendet (?:von|mit)(?: meinem)?|von meinem|verzonden (?:vanaf|met)(?: mijn)?) (?:iphone|ipad|galaxy|samsung(?: galaxy)?|android|huawei|xiaomi|outlook|libero mail|yahoo mail|smartphone|cellulare)(?: (?:gesendet|(?:per|for|fur|voor) (?:ios|iphone|android)))?\.?[ \t]*$/gim;
const DATE = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b/g;

export type TopicCase = { language: string; orderNumber: string; customerName: string };

const words = (s: string) => plain(s.replace(/ß/g, "ss")).match(/[\p{L}\d#€$£%@&+]+/gu) ?? [];

const withOrder = (s: string, order: string) => (order ? s.replace(new RegExp(`(?<![\\d#])#?${order}(?!\\d)`, "g"), " #n ") : s);

/** O motivo para não responder só com o template, ou null se ele responde a tudo. */
export function offTopic(text: string, topic: Topic, c: TopicCase): string | null {
  const lang = c.language.slice(0, 2).toUpperCase() as Lang;
  if (!REQUEST[lang]) return `o idioma «${c.language}» não está preparado para envio automático.`;

  if (text.length > MAX_TEXT) return "o email do cliente é comprido demais para uma resposta automática.";
  let own = text.replace(/\r/g, "").replace(/？/g, "?");
  if (FORM.test(own)) {
    const at = FORM_BODY.exec(own);
    if (!at) return "não se reconhece o formulário de contacto.";
    // Depois da frase de abertura, que acaba no primeiro ponto. O telefone só tem números e o nome é o do cliente.
    const known = new Set(words(c.customerName));
    let field = "";
    for (const line of own.slice(own.indexOf(".") + 1, at.index).split("\n")) {
      const label = /^[ \t]*([^:]{1,60}):/.exec(line);
      if (label) field = label[1].trim();
      const value = label ? line.slice(label[0].length) : line;
      if (!field && value.trim()) return "não se reconhece o formulário de contacto.";
      if (label && !FORM_FIELD.test(field)) return `o formulário tem um campo que não se conhece («${field}»).`;
      const extra = /tele|phone/i.test(field) ? /[^\d\s+()./-]/.test(value) : /^(?:nome|name)$/i.test(field) ? words(value).some((w) => !known.has(w)) : /\S\s+\S/.test(value.trim()) || (/^(?:prefisso|country)/i.test(field) && /[^\sa-z]/i.test(value));
      if (extra) return "o formulário tem mais alguma coisa escrita nos campos.";
    }
    own = own.slice(at.index + at[0].length);
  }
  const order = orderDigits(c.orderNumber)[0] ?? "";
  if (/\p{Extended_Pictographic}|[:;]-?[([]/u.test(own)) return "o email tem um símbolo que pode querer dizer alguma coisa.";
  if (topic === "cancel" && asksWhether(own)) return "o cliente pode estar a perguntar se cancelámos.";
  const names = new Set(plain(c.customerName).match(/\p{L}+/gu) ?? []);
  const isName = (l: string) => {
    const w = words(l);
    return w.every((x) => names.has(x));
  };
  const flat = own
    .replace(STAMP, "\f")
    .replace(DEVICE, "\n")
    .split("\f")
    .map((mail) => {
      // A assinatura: as últimas linhas só com o nome do cliente.
      const lines = mail.split("\n");
      while (lines.length && isName(lines[lines.length - 1])) lines.pop();
      return lines.join("\n");
    })
    .join("\n")
    .replace(DATE, " #d ");
  let all = words(withOrder(flat, order)).join(" ");
  if (names.size) {
    const name = `(?: (?:${[...names].join("|")}))+`;
    all = all
      .replace(new RegExp(`(?:^| )(?:sono|mi chiamo)${name}(?= |$)`, "g"), " ")
      .replace(new RegExp(`((?:^| )(?:saluti|cordialmente|grazie|gru(?:ss|b)en?|gru(?:ss|b)e|dank|groet|groeten|regards|thanks))${name}$`), "$1")
      .replace(/ +/g, " ")
      .trim();
  }
  if (!all) return null;
  const at = reach(all, phrases(lang, topic));
  if (at < all.length) return `o cliente escreveu algo a que o template pode não responder («${all.slice(at, at + 40).trim()}»).`;
  if (topic === "cancel" && UNDO.test(all)) return "o cliente pode querer manter a encomenda.";
  if (GOODS.filter((g) => g.test(all)).length > 1) return "o cliente fala de mais do que um artigo.";
  const polite = reach(all, phrases(lang, null)) >= all.length;
  return polite || CORE[topic].test(all) ? null : "o email do cliente não traz um pedido claro.";
}

const REPLY_PREFIX = /^(?:\s*(?:re|r|aw|antw|sv|fwd?|i|wg)\s*:)+/i;
/** Assuntos dos emails automáticos da loja («Ordine #1234 confermato») e os que só dizem de que se trata. */
const SUBJECT =
  /^(?:(?:l |il |mio |my |meine |ihre |mijn |uw )*(?:ordine|order|bestellung|bestelling)(?: (?:n |nr |no |numero |number )?#n)?|#n)(?: (?:del|vom|van|of) #d)?(?: (?:confermato|confirmed|bestatigt|bevestigd|spedito|shipped))?$/;
const FORM_SUBJECT = /^\s*(?:nuovo messaggio cliente|new customer message)\b/i;

/** Texto do cliente depois do início da citação: só se aceita o que é citado (>), sem perguntas, ou é nosso. */
function afterQuote(quoted: string, sent: SentMessage[]): boolean {
  if (!quoted.trim()) return false;
  const lines = quoted.replace(/\r/g, "").split("\n");
  if (!lines[0].startsWith(">")) {
    // O cabeçalho ocupa até três linhas e a primeira já traz a data ou o endereço; senão pode ser uma frase do cliente.
    const end = lines.slice(0, 3).findIndex((l) => /:\s*$/.test(l));
    if (end < 0 || !/\b20\d{2}\b|\b\d{1,2}[/.]\d{1,2}\b|@/.test(lines[0])) return true;
    lines.splice(0, end + 1);
  }
  const line = (l: string) => words(l).join(" ");
  const ours = new Set(sent.flatMap((s) => s.text.split("\n").map(line)));
  return lines.some((l) => {
    if (line(l.replace(DEVICE, "")) === "" || ours.has(line(l))) return false;
    // Uma pergunta que não é nossa dentro da citação pode ter sido escrita ali pelo cliente.
    return !l.trimStart().startsWith(">") || l.includes("?");
  });
}

/**
 * O mesmo para todos os emails que o cliente mandou, também os antigos: um email nosso pelo meio não prova que lhe
 * respondemos a tudo.
 */
export function mailOffTopic(mail: CustomerMail, topic: Topic, c: TopicCase, sent: SentMessage[]): string | null {
  const order = orderDigits(c.orderNumber)[0] ?? "";
  for (const m of mail.emails) {
    if (m.files) return "um email do cliente traz anexos.";
    if (afterQuote(m.quoted ?? "", sent)) return "o cliente escreveu também por baixo do texto citado.";
    const why = offTopic(m.text, topic, c);
    if (why) return why;
    const subject = m.subject.replace(REPLY_PREFIX, "").trim();
    if (FORM.test(m.text) && FORM_SUBJECT.test(subject)) continue;
    if (sent.some((s) => s.subject && s.subject.replace(REPLY_PREFIX, "").trim() === subject)) continue;
    const flat = words(withOrder(subject.replace(DATE, " #d "), order)).join(" ");
    if (!SUBJECT.test(flat) && offTopic(subject, topic, c)) return `o assunto do email pode dizer outra coisa («${subject.slice(0, 60)}»).`;
  }
  return null;
}
