/**
 * O template responde, por si, a tudo o que o cliente escreveu? (decisão do Emanuel, 23/12/2026: um template não se
 * usa por inteiro quando o cliente pergunta outra coisa, por exemplo pelo rastreio ou por outra cor.)
 *
 * Não se procuram assuntos proibidos, porque a lista nunca fica completa: só passa o que se conhece. Cada palavra do
 * cliente tem de ser do pedido a que o template responde, ou de cortesia. Uma palavra desconhecida, um número ou uma
 * pergunta a mais retém, e a resposta fica «Para aprovar», para ser adaptada. Sem base de dados nem rede.
 */

import { orderDigits, plain, type CustomerMail } from "@/lib/mail/case-auto-core";

/** Cancelar, devolver ou saber da encomenda. */
export type Topic = "cancel" | "return" | "status";
export const topicOf = (template: number): Topic => (template === 7 ? "return" : template === 5 || template === 18 ? "cancel" : "status");

type Lang = "IT" | "DE" | "NL" | "EN";
type Words = Record<Topic | "any", string>;

/** Expressões de uma palavra, já sem acentos e em minúsculas; cada uma vale para a palavra inteira. */
const WORDS: Record<Lang, Words> = {
  IT: {
    any: `buongiorno buonasera buon buona buone giorno giornata sera serata salve ciao gentil[ei] gentilmente spettabile spett le lei voi vi ve mi me io noi
      grazie mille tante molte ringrazi(?:o|amo) anticipatamente anticipo cordial(?:i|mente|ita) distinti saluti saluto cortesia cortesemente favore prego scus(?:a|i|ate|atemi) scusarmi per
      il lo la l i gli un uno una d di del dello della dell dei degli delle da dal dalla dall a al allo alla all ai in nel nella nell con su sul sulla e ed o che si ne ci se
      mio mia miei mie vostr[oaie] vs questo questa quest quello quella suddett[oa] presente oggetto merito relativ[oa] riferimento riguardo
      ho abbiamo avrei vorrei vorremmo voglio vogliamo desider(?:o|erei|iamo) chied(?:o|iamo|erei|ervi) richied(?:o|iamo|ervi) richiesta posso possiamo potrei potete potreste puo possibile e' sono sia
      ordin(?:e|i|ato|ata|ati|are) acquist(?:o|i|ato|ata|ati|are) comprat[oaie] fatto effettuat[oa] numero n nr num data
      articol[oi] prodott[oi] cap[oi] maglion[ei] magli[ae] giacc(?:a|he|one|oni) giubbott[oi] giubbin[oi] cappott[oi] pantalon[ei] scarp[ae] stival[ei] borsa
      gennaio febbraio marzo aprile maggio giugno luglio agosto settembre ottobre novembre dicembre oggi ieri
      chiedere conoscere avvisare scritto sito inserito selezionato relativamente confermat[oa] totale attend(?:o|iamo) attesa rest(?:o|iamo) rimango riscontro risposta rispondere fate(?:mi|ci) sapere notizie conferma confermat(?:e|emi) confermare`,
    cancel: `annull(?:are|arlo|arla|arne|ate|atemi|ato|amento|o) anull(?:are|ate|amento) cancell(?:are|arlo|arla|arne|ate|azione|o) stornare storno togli(?:ere|erlo|erla|erne|ete) elimin(?:are|arlo|arla|arne|ate) rimuovere
      rimbors(?:o|are|arlo|arla|arne|ate|armi|atemi) recesso ripensamento
      errore errori sbagli(?:o|ato|ando) erroneamente involontariamente purtroppo due doppi[oae] volte secondo seconda solo soltanto stess[oaie] ugual[ei] identic[oaie] piu non
      importo somma pagat[oaie] pagamento carta credito perche percio quindi invece ma pero appena anche avevo volevo volevamo bisogno serve interessat[oaie] come avere ricevere prendere pres[oi] cambiato idea prima venga vengano spedit[oai] attenzione appena realta serve servono`,
    return: `res[oi] restitu(?:ire|irlo|irla|irli|irle|zione) render(?:e|lo|la|li|le) rimbors(?:o|are|armi)
      ricevut[oaie] arrivat[oaie] pacco merce come fare farlo procedere procedura procedimento modalita istruzioni indicazioni indicarmi indicarci dirmi dirci darmi darci dare avviare iniziare devo dovrei dobbiamo bisogno avere ottenere sapere qual quali`,
    status: `dove dov quando qual stato punto trova arriv(?:a|o|era|ato|ata|ati|are) consegn(?:a|ato|ata|ati|are) riceve(?:re|ro|remo) ricevut[oaie] sped(?:ito|ita|iti|ire|izione) partit[oa] viaggio transito
      dare dirmi darmi tracciament[oi] tracciabilita tracciare tracking codice pacco merce corriere sapere avere informazion[ei] aggiornament[oi] indicazioni aspett(?:o|ando|iamo) sto stiamo ancora non niente nulla verra previst[oa] tempi giorni entro ultimo ma ad`,
  },
  DE: {
    any: `hallo guten tag morgen abend sehr geehrte[rn]? damen und herren liebe[rs]? danke vielen dank besten im voraus bitte mit freundlichen viele beste gru(?:ss|sse|ssen|be|ben) mfg
      ich wir sie ihnen mir mich uns mein(?:e|en|er|em)? ihr(?:e|en|er|em)? unser(?:e|en)? der die das den dem des ein(?:e|en|er|em|es)? diese[rnms]? es zu zur zum von vom fur auf an am in bei uber oder
      mochte[n]? will wollen wurde[n]? kann konnen konnte konnten habe haben hatte bin ist sind war gerne moglich
      bestell(?:ung|ungen|t|en|te) auftrag gekauft kauf nummer nr artikel ware produkt pullover jacke mantel hose schuhe stiefel tasche
      januar februar marz april mai juni juli august september oktober november dezember heute gestern ruckmeldung antwort nachricht bestatigen bestatigung warte`,
    cancel: `stornier(?:en|t|ung) storno abbestellen widerruf(?:en)? zuruckziehen kundigen erstattung ruckerstattung versehentlich aus versehen fehler irrtum irrtumlich falschlicherweise doppelt zwei zweimal zweite[nrs]? nur statt mehr nicht leider aber weil da dass gleiche[nr]? selbe[nr]? brauche`,
    return: `zuruck(?:geben|senden|schicken|zugeben|zusenden|zuschicken)? ruckgabe rucksendung retoure erstattung ruckerstattung erhalten bekommen paket wie was muss vorgehen gehe vor informationen anleitung mitteilen sagen geben`,
    status: `wo wann wie befindet steht status stand paket sendung lieferung geliefert liefern kommt komme ankommen angekommen ankunft versendet versandt verschickt versand unterwegs sendungsnummer sendungsverfolgung verfolgen verfolgung tracking wissen erfahren information(?:en)? auskunft noch nicht nichts bisher erhalten bekommen erhalte bekomme wird wurde`,
  },
  NL: {
    any: `hallo hoi goede(?:morgen|middag|navond|ndag)? morgen middag avond dag beste geachte heer mevrouw dank bedankt u je jullie uw alvast voor met vriendelijke groet(?:en|jes)? mvg alstublieft graag
      ik wij we mij me ons mijn onze het de een deze dit dat is zijn was ben heb hebben had te om van op aan in bij over of en er zou wil willen kan kunnen kunt mogelijk
      bestell(?:ing|ingen|en) besteld order gekocht aankoop nummer nr artikel(?:en)? product trui jas broek schoenen laarzen tas
      januari februari maart april mei juni juli augustus september oktober november december vandaag gisteren reactie antwoord bericht hoor hoop bevestigen bevestiging`,
    cancel: `annuleren geannuleerd annulering annuleer cancelen gecanceld herroepen terugbetaling verwijderen per ongeluk vergissing fout foutief dubbel twee tweede keer maar slechts niet meer helaas want omdat dezelfde hetzelfde nodig`,
    return: `retour retourneren retourzending terugsturen terugzenden terugbetaling teruggeven ontvangen gekregen pakket hoe moet doen werkt procedure instructies informatie weten laten`,
    status: `waar wanneer hoe status staat pakket zending levering geleverd leveren bezorgd bezorging komt aankomen aangekomen verzonden verstuurd verzending onderweg track trace tracking volgen code weten informatie nog niet niets ontvangen ontvang gekregen wordt laten`,
  },
  EN: {
    any: `hello hi dear sir madam team good morning afternoon evening day thank thanks you many much very in advance please kind kindly best regards sincerely yours
      i we me us my our your the a an this that it is are was am have has had ve d be to of for from on at with and or if as so would like want could can may possible
      order(?:s|ed)? purchase[d]? bought placed number no item[s]? product[s]? jacket[s]? coat[s]? jumper[s]? sweater[s]? trousers shoes boots bag
      january february march april may june july august september october november december today yesterday reply response let know look forward hearing confirm confirmation`,
    cancel: `cancel(?:led|ed|lation|ation)? remove withdraw refund mistake[n]?(?:ly)? error accident(?:ally)? by twice two double duplicate second only one same not no longer need don t instead but because unfortunately`,
    return: `return(?:ed|ing|s)? refund send back received arrived parcel package how do should proceed process procedure instructions information advise need tell what start`,
    status: `where when how status parcel package delivery delivered deliver arrive[ds]? arriving shipped shipping shipment dispatched sent track(?:ing)? receive[d]? receiving information update[s]? any news still not yet nothing waiting expect(?:ed)? will s long been`,
  },
};
const COMPILED = new Map<string, RegExp>();
function known(lang: Lang, topic: Topic): RegExp {
  const key = `${lang}:${topic}`;
  const cached = COMPILED.get(key);
  if (cached) return cached;
  const words = `${WORDS[lang].any} ${WORDS[lang][topic]}`.split(/\s+/).map(plain);
  const re = new RegExp(`^(?:${words.join("|")})$`);
  COMPILED.set(key, re);
  return re;
}

/** O pedido em si: uma pergunta sem nenhuma destas palavras é outra pergunta. */
const CORE: Record<Topic, RegExp> = {
  cancel: /\b(?:annul|anull|cancel|storn|togli|elimin|rimuov|rimbors|recess|abbestell|widerruf|zuruckzieh|erstatt|herroep|verwijder|terugbetal|remov|withdraw|refund)/,
  return: /\b(?:res[oi]\b|restitu|render|rimbors|procedura|procedere|istruzioni|indicazioni|modalita|ruckgabe|rucksend|zuruck|retour|erstatt|terug|return|send .*back|refund)/,
  status: /\b(?:ordin|acquist|pacco|merce|sped|consegn|arriv|ricev|tracc|track|bestell|paket|sendung|liefer|komm|versand|versend|verschick|pakket|zending|lever|bezorg|verz|order|parcel|package|deliver|ship|receiv)/,
};
/** «Não cancelem» é o contrário do pedido. Na devolução, a negação já não está nas palavras conhecidas. */
const NEGATED: Record<Topic, RegExp | null> = {
  cancel: /\b(?:non|not|don't|nicht|niet) (?:[a-z']+ ){0,3}(?:annull|anull|cancell|cancel|storn|togli|elimin|rimuov|annuleren)|(?:storn|widerruf|annul|cancel)[a-z]* (?:[a-z]+ ){0,2}(?:nicht|niet)\b/,
  return: null,
  status: null,
};

const FORM = /modulo di contatto|contact form|kontaktformular|contactformulier/i;
const FORM_BODY = /^[ \t]*(?:commenta|commento|messaggio|comment|message|body|kommentar|nachricht|opmerking|bericht)[ \t]*:[ \t]*$/im;
/** «[22/12 13:21, formulário]» ou «23/12/2026 10:16 (formulário)»: a rotina separa assim vários emails. */
const STAMP = /^[ \t]*\[[\d/.: ,a-zà-ú]{4,60}\]|^[ \t]*\d{1,2}\/\d{1,2}(?:\/\d{2,4})? \d{1,2}:\d{2}(?: \([a-zà-ú ]{1,20}\))?[ \t]*$/gim;
const DEVICE = /^[ \t]*(?:inviato da(?:l mio)?|sent from(?: my)?|gesendet von|von meinem|verzonden (?:vanaf|met)) [^\n?]{1,40}$/gim;
const DATES = /\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{1,2}[ .]+(?=[a-z]{3,9} \d{4}\b)|\b20\d{2}\b/g;

export type TopicCase = { language: string; orderNumber: string; customerName: string };

/** O motivo para não responder só com o template, ou null se ele responde a tudo. */
export function offTopic(text: string, topic: Topic, c: TopicCase): string | null {
  const lang = c.language.slice(0, 2).toUpperCase();
  if (!(lang in WORDS)) return `o idioma «${c.language}» não está preparado para envio automático.`;
  const re = known(lang as Lang, topic);

  let own = text.replace(/\r/g, "");
  if (FORM.test(own)) {
    const at = FORM_BODY.exec(own);
    if (at) own = own.slice(at.index + at[0].length);
  }
  own = own.replace(STAMP, "\n\n").replace(DEVICE, "\n\n");
  const order = orderDigits(c.orderNumber)[0];
  const names = new Set(plain(c.customerName).split(/[^\p{L}]+/u).filter((w) => w.length > 1));

  // Uma linha em branco também acaba a frase; uma quebra simples pode ser só do programa de email.
  const sentences = own
    .replace(/ß/g, "ss")
    .split(/\n[ \t]*\n/)
    .flatMap((p) => plain(p).match(/[^.!?;]+[.!?;]*/g) ?? []);
  for (const s of sentences) {
    let rest = s.replace(DATES, " ");
    if (order) rest = rest.replace(new RegExp(`(?<!\\d)${order}(?!\\d)`, "g"), " ");
    const number = /\d{3,}|\d+[.,]\d+|[€$£@]|https?:|www\./.exec(rest);
    if (number) return `o cliente escreveu algo a que o template pode não responder («${number[0]}»).`;
    const words = rest.match(/\p{L}+/gu) ?? [];
    const odd = words.find((w) => !names.has(w) && !re.test(w));
    if (odd) return `o cliente escreveu algo a que o template pode não responder («${odd.slice(0, 30)}»).`;
    if (s.includes("?") && words.length && !CORE[topic].test(s)) return `o cliente faz outra pergunta («${s.trim().slice(0, 60)}»).`;
    if (NEGATED[topic]?.test(s)) return "o cliente pode estar a dizer o contrário do pedido.";
  }
  return null;
}

/** O assunto só conta quando é o cliente que o escreve: nem resposta nossa, nem o do formulário da loja. */
const REPLY_SUBJECT = /^\s*(?:re|r|aw|antw|sv|fwd?|i|wg)\s*:/i;

/** O mesmo para os emails que o cliente mandou depois de `after`, o nosso último email antes deste assunto. */
export function mailOffTopic(mail: CustomerMail, topic: Topic, c: TopicCase, after: number): string | null {
  for (const m of mail.emails) {
    if (m.date.getTime() <= after) continue;
    const subject = REPLY_SUBJECT.test(m.subject) || FORM.test(m.text) ? "" : m.subject;
    const why = offTopic(m.text, topic, c) ?? offTopic(subject, topic, c);
    if (why) return why;
  }
  return null;
}
