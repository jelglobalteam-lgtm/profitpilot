import { parseLocaleNumber } from "@/lib/parse-number";
import { isServerWritten } from "@/lib/whatsapp-outbox-limits";

/**
 * Travão dos custos (Emanuel, 23/12/2026 03:51: «preciso de mais rigor quando o dinheiro sai da minha conta»).
 * Um texto que aceita um custo só chega à aprovação com o valor máximo e as palavras dele a autorizá-lo, e aprova-se
 * escrevendo o valor. O que só pode ter um custo (um reenvio, por exemplo) mostra-se antes do texto e pede uma
 * confirmação à parte. Funções puras, também usadas no ecrã: o servidor repete sempre a conferência.
 *
 * Limite: reconhece frases, não intenções. Uma formulação nova pode escapar.
 */

export type CostScan = {
  /** Frases que aceitam um custo. */
  accepts: string[];
  /** Frases que podem ter um custo sem o aceitarem: reenvios, trocas, valores por explicar. */
  maybe: string[];
};

const AMOUNT = /(?:[€$]|\beur\b|\busd\b)\s*\d+(?:[.,]\d+)*|\d+(?:[.,]\d+)*\s*(?:[€$]|\b(?:eur|euros?|usd|d[oó]lares)\b)/gi;
const hasAmount = (s: string) => s.search(AMOUNT) >= 0;
const amountsIn = (s: string) => (s.match(AMOUNT) ?? []).map((m) => parseLocaleNumber(m.replace(/[^\d.,]/g, ""))).filter((n): n is number => n !== null);

const FEE = /\b(?:costs?|fees?|charges?|price|surcharge|custos?|taxas?|preço|encargos?)(?![\p{L}])/iu;
const SERVICE =
  /\b(?:re-?send|re-?sent|re-?ship(?:ment|ped|ping)?|re-?deliver(?:y|ed)?|second delivery|replacements?|exchange|(?:send|ship|deliver)\b[^.]{0,60}\bagain|new (?:shipment|parcel|package)|express|re-?envi(?:o|os|ar|em|ado|ada)|nova (?:entrega|expedição|remessa)|(?:enviar|enviem|envie|entregar|entreguem)(?![\p{L}])[^.]{0,60}(?:de novo|outra vez|novamente)|substituição|troca|expresso)(?![\p{L}])/iu;
const YES =
  /(?:\b(?:we|i)(?:'ll| will| can| do| also)? (?:accept|agree|approve|authori[sz]e|confirm|pay|cover)\b|\b(?:you (?:can|may)|please) (?:charge|deduct|debit)\b|\b(?:is|are|it's|that's) (?:fine|ok(?:ay)?|accept(?:ed|able)|approved|agreed)\b|\bgo ahead\b|(?<![\p{L}])(?:aceitamos|aceito|concordamos|concordo|autorizamos|autorizo|aprovamos|aprovo|confirmamos|confirmo|pagamos|pago|pagaremos|suportamos|assumimos)(?![\p{L}])|(?<![\p{L}])(?:pode|podem) (?:cobrar|descontar|debitar|avançar)|(?<![\p{L}])(?:está|estão|parece-nos|fica) (?:bem|ok|aceite|aceites|aprovado|autorizado)(?![\p{L}])|(?<![\p{L}])(?:avancem|avance)(?![\p{L}]))/iu;
const NO = /\b(?:not|never|cannot|no longer|before|until|unless)\b|n't\b|(?<![\p{L}])(?:não|nunca|antes|até|sem que)(?![\p{L}])/iu;
const FREE = /\bfree(?: of charge)?\b|\b(?:no|without(?: any)?|zero) (?:extra |additional )?(?:cost|charge|fee)|\bat your (?:own )?(?:cost|expense)\b|\bsem (?:qualquer |nenhum )?(?:custos?|encargos?)|\bgratuit|\bgrátis\b|\ba vosso cargo\b/iu;
/** Dinheiro que vem para nós, ou que já saiu: não é um custo novo. */
const CLAIM =
  /\b(?:credit|refund|reimburs\w*|compensat\w*|give back|return the|overcharged|charged|paid|invoiced?|we (?:asked|disagree|expected)|should be|shows)\b|(?<![\p{L}])(?:cr[eé]dit\p{L}*|reembols\p{L}*|devol\p{L}*|cobr(?:ou|aram|ado|ada)|pag(?:ámos|ou|o a|a a)|faturad\p{L}*|fatura)(?![\p{L}])/iu;
/** «Podem cobrar na próxima fatura»: fala de faturas e é um custo na mesma. */
const CHARGE_US = /\b(?:you (?:can|may)|please) (?:charge|deduct|debit)\b|(?<![\p{L}])(?:pode|podem) (?:cobrar|descontar|debitar)/iu;
/** Perguntar o preço, ou pedir que nos digam antes, não aceita nada. */
const ASK = /\?\s*$|\b(?:tell|let) us\b|\bif there is\b|(?<![\p{L}])(?:digam?-nos|diga-nos|avisem?-nos|se houver)(?![\p{L}])/iu;

/** Só pede notícias de um reenvio; «can you deliver again?» já pede o reenvio. */
const NEWS = /^(?:what|has|have|had|did|when|why|where|is|are|was|qual|quais|quando|porque|já|foi|foram|é|são)(?![\p{L}])[^?]*\?$/iu;

function sentences(text: string): string[] {
  return String(text ?? "")
    .split(/\n+|(?<=[.!?;])\s+|,?\s+(?=(?:but|mas)\s)/u)
    .map((s) => s.replace(/^\s*(?:\d{1,2}[.)]|[-•])\s+/, "").replace(/\*/g, "").trim())
    .filter(Boolean);
}

/** Uma língua. O contexto do valor («o reenvio. 7 € está bem») vem na frase anterior, por isso cada frase chega por si. */
function scanOne(text: string): CostScan {
  const accepts: string[] = [];
  const maybe: string[] = [];
  for (const s of sentences(text)) {
    if (FREE.test(s)) continue;
    const amount = hasAmount(s);
    const cost = amount || FEE.test(s);
    const service = SERVICE.test(s);
    const claim = CLAIM.test(s) && !CHARGE_US.test(s);
    if (YES.test(s) && !NO.test(s) && !ASK.test(s) && (service || (cost && !claim))) accepts.push(s);
    else if (service && !NO.test(s) && !NEWS.test(s)) maybe.push(s);
    else if (amount && !claim && !NO.test(s) && !ASK.test(s)) maybe.push(s);
  }
  return { accepts, maybe };
}

/** O que a mensagem à Mia compromete, lido nas duas línguas: conta a mais grave. */
export function scanMiaCost(text: string, textPt = ""): CostScan {
  const en = scanOne(text);
  const pt = scanOne(textPt);
  const pick = (k: keyof CostScan) => (pt[k].length ? pt[k] : en[k]);
  return { accepts: pick("accepts"), maybe: pick("maybe") };
}

/** Autorização do Emanuel para um custo: o que ele escreveu, quando e onde. */
export type CostAuthorization = {
  /** Máximo no total, em euros. */
  maxEur: number;
  /** O que se paga, em poucas palavras. */
  what: string;
  /** Encomendas, sem #. */
  orders: string[];
  quote: string;
  saidAt: string;
  messageId: string;
};

const AUTH_MAX_AGE_MS = 7 * 86_400_000;
const REFUSAL = /^\s*n[ãa]o(?![\p{L}])|(?<![\p{L}])n[ãa]o (?:pag|aceit|autoriz|quero|aprov)|(?<![\p{L}])(?:nem pensar|esquece)/iu;
const PER_ORDER = /\b(?:each|every|per (?:order|parcel|shipment|package))\b|(?<![\p{L}])(?:por|cada) (?:encomenda|pacote|envio|uma|um)(?![\p{L}])|(?<![\p{L}])cada(?![\p{L}])/iu;
const orderNumbers = (s: string) => [...new Set([...s.matchAll(/(?<!\d)#?(\d{4,6})(?=-[A-Z]|(?!\d|[.,]\d))/g)].map((m) => m[1]))];
export const eur = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;

/** A autorização serve para este texto? O servidor não vê a conversa: guarda a citação e o id para se conferir. */
export function checkCostAuthorization(input: { text: string; textPt?: string; cost: CostAuthorization; now: Date }): string | null {
  const { cost, now } = input;
  if (!Number.isFinite(cost.maxEur) || cost.maxEur <= 0) return "Falta o valor máximo do custo ('max_eur', maior do que zero).";
  if (!cost.what.trim()) return "Falta dizer o que se paga ('what').";
  if (!cost.orders.length || cost.orders.some((o) => !/^\d{3,6}$/.test(o))) return "Faltam as encomendas a que o custo diz respeito ('orders').";
  const bad = checkQuote(cost, now);
  if (bad) return bad;
  const absent = cost.orders.filter((o) => !new RegExp(`(?<!\\d)${o}(?!\\d)`).test(input.text));
  if (absent.length) return `O texto não fala de ${absent.map((o) => `#${o}`).join(", ")}.`;

  const quoted = orderNumbers(cost.quote);
  const outside = quoted.length ? cost.orders.filter((o) => !quoted.includes(o)) : [];
  if (outside.length) return `As palavras dele não falam de ${outside.map((o) => `#${o}`).join(", ")}.`;
  const said = amountsIn(cost.quote);
  if (said.length && cost.maxEur > Math.max(...said) * cost.orders.length + 0.005)
    return `O máximo pedido (${eur(cost.maxEur)}) passa o que ele escreveu.`;

  let needed = 0;
  for (const s of scanOne(input.text).accepts) {
    needed += amountsIn(s).reduce((a, b) => a + b, 0) * (PER_ORDER.test(s) ? cost.orders.length : 1);
  }
  if (needed > cost.maxEur + 0.005) return `O texto aceita ${eur(needed)} e o máximo autorizado é ${eur(cost.maxEur)}.`;
  return null;
}

/** A citação tem o que é preciso para se conferir, e não é um «não». */
export function checkQuote(a: Pick<CostAuthorization, "quote" | "saidAt" | "messageId">, now: Date): string | null {
  if (!a.quote.trim()) return "Faltam as palavras exatas do Emanuel a autorizar o custo ('quote').";
  if (REFUSAL.test(a.quote)) return "As palavras citadas não autorizam o custo.";
  if (!/^cmsg_[A-Za-z0-9]{8,}$/.test(a.messageId)) return "Falta o id da mensagem dele ('message_id', cmsg_...).";
  const at = /T\d{2}:\d{2}.*(Z|[+-]\d{2}:\d{2})$/.test(a.saidAt) ? Date.parse(a.saidAt) : NaN;
  if (Number.isNaN(at)) return "'said_at' tem de ser a data e hora ISO com fuso.";
  if (at > now.getTime() + 120_000) return "A hora da autorização está no futuro.";
  if (now.getTime() - at > AUTH_MAX_AGE_MS) return "A autorização tem mais de 7 dias: pedir uma nova.";
  return null;
}

/** O que as palavras dele deixam por dizer, para ele ver antes de confirmar. */
export function quoteGaps(cost: CostAuthorization): string {
  const gaps = [amountsIn(cost.quote).length ? "" : "o valor", orderNumbers(cost.quote).length ? "" : "a encomenda"].filter(Boolean);
  return gaps.length ? `Nestas palavras não diz ${gaps.join(" nem ")}.` : "";
}

/** O valor que ele escreveu para confirmar é o que está no ecrã? */
export function amountConfirmed(typed: unknown, amount: number): boolean {
  const n = parseLocaleNumber(typed);
  return n !== null && Math.abs(n - amount) < 0.005;
}

/** O valor do custo dito nas palavras dele, para a aprovação por palavras. */
export function spokenAmount(quote: string, maxEur: number | null | undefined): string | null {
  return maxEur && amountsIn(quote).some((n) => Math.abs(n - maxEur) < 0.005) ? String(maxEur) : null;
}

export type MiaConfirmation = {
  /** O valor escrito por ele, quando a mensagem leva um custo autorizado. */
  amount?: string | null;
  /** Confirmou que a mensagem pode ter um custo e que não autoriza nenhum. */
  seen?: boolean;
};

/** Última porta antes de uma mensagem à Mia ficar aprovada, venha da app ou da conversa. */
export function miaApprovalBlocker(row: { kind?: string | null; text: string; textPt?: string | null; cost?: { maxEur: number } | null }, c: MiaConfirmation): string | null {
  if (isServerWritten(row.kind)) return null;
  if (row.cost) return amountConfirmed(c.amount, row.cost.maxEur) ? null : `Esta mensagem aceita um custo. Para a aprovar, escreva o valor: ${eur(row.cost.maxEur)}.`;
  const scan = scanMiaCost(row.text, row.textPt ?? "");
  if (scan.accepts.length) return `O texto aceita um custo sem a sua autorização, e não pode seguir: «${scan.accepts[0].slice(0, 160)}».`;
  if (scan.maybe.length && !c.seen) return "Esta mensagem pode ter um custo. Confirme primeiro que o viu.";
  return null;
}

/** Um pedido ao fornecedor na PrimeFlow sai logo, sem ecrã de aprovação: o que nos pode ser cobrado precisa das palavras dele. */
export function specialRequestCostBlocker(r: { category: string; description: string; quote: string; saidAt: string; messageId: string }, now: Date): string | null {
  const scan = scanMiaCost(r.description);
  if (scan.accepts.length) return `O texto aceita um custo («${scan.accepts[0].slice(0, 160)}»): num pedido ao fornecedor nunca se aceitam custos.`;
  // Aqui conta tudo o que fala de reenvio, mesmo dito gratuito: o fornecedor pode cobrar na mesma.
  if (r.category !== "mudar_tamanho_variante" && !scan.maybe.length && !SERVICE.test(r.description)) return null;
  const bad = checkQuote(r, now);
  return bad ? `Este pedido pode ser-nos cobrado (reenvio, troca ou mudança de artigo). ${bad}` : null;
}

/** Uma disputa também sai logo e pode acabar num envio cobrado: nunca aceita custos e leva sempre as palavras dele, sobre esta encomenda. */
export function disputeCostBlocker(r: { message: string; order: string; quote: string; saidAt: string; messageId: string }, now: Date): string | null {
  const scan = scanMiaCost(r.message);
  if (scan.accepts.length) return `O texto aceita um custo («${scan.accepts[0].slice(0, 160)}»): numa disputa nunca se aceitam custos.`;
  const bad = checkQuote(r, now);
  if (bad) return `Uma disputa só se abre com o pedido escrito do Emanuel. ${bad}`;
  const quoted = orderNumbers(r.quote);
  const order = r.order.replace(/\D/g, "");
  return quoted.length && !quoted.includes(order) ? `As palavras dele não falam de #${order}.` : null;
}

/* ---------------------------------------------------------------- Emails a clientes */

const SHIP_AGAIN =
  /(?:nuov[ao] (?:spedizione|consegna|invio)|(?<![\p{L}])(?:rispedi|reinvi|rinvi(?:o|are|eremo|amo) (?:il pacco|l'ordine|l'articolo))|(?:inviar\p{L}*|spedir\p{L}*|invieremo|spediremo|mander\p{L}*) (?:\p{L}+ )?(?:un'altr[ao]|un nuovo|una nuova)|articolo sostitutivo|(?:sostituiremo|sostituiamo)|new (?:shipment|parcel|delivery)|re-?send|re-?ship|(?:send|ship) you (?:a|another) (?:new |replacement )?|replacement|(?:erneut|noch einmal|nochmals) (?:zu)?(?:senden|versenden|verschicken|zusenden)|neue (?:lieferung|sendung)|ersatz(?:lieferung|artikel)|opnieuw (?:verzenden|versturen|toesturen|sturen)|nieuwe (?:zending|levering)|vervangend|nova (?:expedição|entrega|remessa)|voltar(?:emos)? a enviar|reenvi)/iu;
const ON_US =
  /(?:senza (?:alcun |nessun )?cost[oi]|a nostr[oa] (?:carico|spes[ae])|a (?:carico|spese) nostr[oae]|gratuitamente|free of charge|at no (?:extra |additional )?cost|at our (?:cost|expense)|kostenlos|kostenfrei|auf unsere kosten|kosteloos|gratis|op onze kosten|zonder (?:extra )?kosten|sem (?:qualquer )?custos?|a nosso cargo|por nossa conta)/iu;
const REFUND_NOW =
  /(?:(?:procederemo|procediamo|provvederemo|provvediamo|effettueremo|effettuiamo|emetteremo|abbiamo (?:emesso|autorizzato))[^.]{0,40}\brimborso|le rimborseremo|we (?:will|are going to|have) (?:refund|issue[^.]{0,20}refund|proceed with[^.]{0,20}refund)|(?:erstatten wir|wir (?:erstatten|werden[^.]{0,60}erstatten))|wij? (?:betalen[^.]{0,60}terug|zullen[^.]{0,60}terugbetal)|(?:vamos|iremos) reembolsar|procederemos ao reembolso)/iu;
const NEGATED = /(?<![\p{L}])(?:non|nicht|kein\p{L}*|niet|geen|não|nem|né|not|cannot|unable)(?![\p{L}])|n't\b/iu;
/** Só depois de o artigo voltar, ou ofertas do funil: não é uma promessa de dinheiro por este email. */
const CONDITIONAL =
  /(?:(?:dopo|quando|solo se|una volta|after|once|when|nachdem|sobald|nach (?:erhalt|eingang)|na ontvangst|zodra|após|depois|quando)(?![\p{L}])|le proponiamo[^.]{0,60}(?:rimborso|credito)|la nostra (?:offerta|proposta)|our offer|unser angebot|ons aanbod|a sua scelta|verificheremo|stiamo verificando|vostra richiesta|sua richiesta|your request)/iu;
const STANDARD_SHIPPING = /(?:la (?:spedizione|consegna) è gratuita|spedizione gratuita|free shipping|kostenloser versand|gratis verzending)/iu;

/**
 * Não é um gasto nosso (6 dos 10 avisos medidos a 23/12/2026): o transportador voltar a tentar a entrega, ou um envio
 * que oferecemos com o preço para o cliente. Uma nova expedição, seja quem for que a frase diz que a faz, conta sempre.
 */
const CARRIER_RETRY =
  /(?:per (?:concordare|organizzare|fissare)[^.]{0,60}(?:contatt|puo|può)|contattar\p{L}* (?:direttamente|il corriere|iMile)|il corriere (?:aveva|ha) (?:programmato|previsto)|per la nuova consegna)/iu;
const CUSTOMER_PAYS = /(?<![\p{L}])possiamo (?:organizzare|effettuare|procedere)[^.]{0,60}con un costo di \d/iu;
/** Somos nós a tratar da entrega («chiediamo noi», «invieremo»): conta, fale ou não do transportador. */
const WE_ACT = /(?<![\p{L}])(?!(?:possiamo|siamo)(?![\p{L}]))\p{L}+(?:remo|iamo)(?![\p{L}])|(?<![\p{L}])(?:noi|nostr[oaie]|ho|abbiamo)(?![\p{L}])/iu;
const notOurs = (s: string) =>
  !WE_ACT.test(s) && (CUSTOMER_PAYS.test(s) || (CARRIER_RETRY.test(s) && !SHIP_AGAIN.test(s.replace(/nuov[ao] consegna/giu, " "))));

/** O dinheiro ou o crédito já dado, ou a caminho, dito como certo. Uma oferta por aceitar não entra aqui. */
const MONEY_WORD =
  "(?:rimbors\\p{L}*|credit[oi]|accredit[oi]|differenza|importo|somma|refund\\p{L}*|credit|amount|difference|erstattung\\p{L}*|rückerstattung\\p{L}*|gutschrift|guthaben|betrag|terugbetaling|tegoed|krediet|bedrag|reembols\\p{L}*|crédito)";
/** Entre o verbo e o dinheiro: «abbiamo inviato la sua richiesta di rimborso» não paga nada. */
const GAP = "(?:(?!richiest|request|anfrage|verzoek|pedido|politic|polic|richtlinie|beleid)[^.]){0,60}?";
const anyOf = (list: string[]) => new RegExp(`(?<![\\p{L}])(?:${list.join("|")})`, "iu");
const PAID = anyOf([
  `(?:abbiamo|ho) (?:\\p{L}+ ){0,3}?(?:effettuato|emesso|disposto|elaborato|avviato|caricato|applicato|inviato|processato|autorizzato|riconosciuto|versato|provveduto|proceduto|eseguito|completato)${GAP}${MONEY_WORD}`,
  "(?:abbiamo|ho) [^.]{0,80}?(?<![\\p{L}])(?:rimborsato|(?:ri)?accreditato|restituito|stornato)(?![\\p{L}])",
  "(?:importo|somma) rimborsat[oa] è",
  `${MONEY_WORD}${GAP}(?:è (?:già )?stat[oa]|risulta) (?:\\p{L}+ ){0,2}?(?:effettuat|emess|dispost|elaborat|avviat|caricat|applicat|inviat|accreditat|riconosciut|versat|process|rimborsat)`,
  `(?:è|sono) (?:già )?stat[oaie] (?:effettuat|emess|elaborat|caricat|applicat|accreditat|riconosciut)\\p{L}*${GAP}${MONEY_WORD}`,
  `${MONEY_WORD}${GAP}è (?:già )?in (?:corso|elaborazione)`,
  "(?:è|sono) stat[oaie] (?:\\p{L}+ ){0,3}?rimborsat[oaie]",
  "(?:rimborso|credito|refund|credit)[^.]{0,40}? (?:è (?:già )?(?:in arrivo|partito)|is (?:already )?on its way)",
  "preso nota della sua scelta[^.]{0,40}(?:rimborso|credito)",
  `we(?:'ve| have) (?:\\p{L}+ ){0,3}?(?:issued|processed|made|sent|added|applied|arranged|initiated|given)${GAP}${MONEY_WORD}`,
  "we(?:'ve| have) (?:\\p{L}+ ){0,2}?(?:refunded|credited|reimbursed)",
  `${MONEY_WORD}${GAP}(?:has|have) (?:now |already )?been (?:\\p{L}+ )?(?:issued|processed|made|sent|added|applied|credited|refunded)`,
  `(?:haben|habe) [^.]{0,80}?${MONEY_WORD}${GAP}(?:veranlasst|überwiesen|ausgeführt|vorgenommen|gebucht|ausgestellt|hinterlegt)`,
  "(?:haben|habe) [^.]{0,80}?(?:erstattet|gutgeschrieben|zurückerstattet|zurücküberwiesen|zurückgezahlt)",
  `${MONEY_WORD}${GAP}wurde[^.]{0,40}?(?:veranlasst|überwiesen|ausgeführt|gutgeschrieben|erstattet|gebucht)`,
  "(?:hebben|heb) [^.]{0,80}?(?:terugbetaald|teruggestort|gecrediteerd|bijgeschreven)",
  `(?:hebben|heb) [^.]{0,80}?${MONEY_WORD}${GAP}(?:verwerkt|uitgevoerd|toegevoegd|toegekend|overgemaakt)`,
  `${MONEY_WORD}${GAP}(?:is|werd) (?:\\p{L}+ ){0,2}?(?:verwerkt|uitgevoerd|toegevoegd|bijgeschreven|overgemaakt|terugbetaald)`,
  "(?:reembols[áa]mos|devolvemos-lhe|credit[áa]mos|emitimos o (?:reembolso|crédito))",
]);
const PAYING = anyOf([
  `(?:procederemo|procediamo|provvederemo|provvediamo|effettueremo|effettuiamo|emetteremo|emettiamo|riconosceremo|riconosciamo|caricheremo|applicheremo|invieremo|disporremo|verseremo)${GAP}${MONEY_WORD}`,
  "(?:accrediteremo|accreditiamo|rimborseremo|rimborsiamo|restituiremo l'importo)",
  `${MONEY_WORD}${GAP}(?:sarà|verrà) (?:\\p{L}+ ){0,2}?(?:effettuat|emess|elaborat|caricat|applicat|accreditat|versat|visibile|disponibile|rimborsat)`,
  `we(?:'ll| will| are going to) (?:\\p{L}+ ){0,2}?(?:issue|process|add|apply|send|proceed with|arrange)${GAP}${MONEY_WORD}`,
  "we(?:'ll| will| are going to) (?:\\p{L}+ ){0,2}?(?:refund|credit|reimburse)",
  `${MONEY_WORD}${GAP}will be (?:\\p{L}+ )?(?:issued|processed|added|applied|credited|refunded|available|visible)`,
  "(?:erstatten wir|wir (?:erstatten|schreiben[^.]{0,60}gut)|wir werden[^.]{0,80}(?:erstatten|gutschreiben))",
  `${MONEY_WORD}${GAP}wird[^.]{0,40}?(?:gutgeschrieben|überwiesen|erstattet|veranlasst)`,
  "wij? (?:betalen[^.]{0,60}terug|storten[^.]{0,60}terug|zullen[^.]{0,80}(?:terugbetal|terugstort|bijschrijv))",
  `${MONEY_WORD}${GAP}(?:wordt|zal)[^.]{0,40}?(?:verwerkt|bijgeschreven|toegevoegd|overgemaakt|terugbetaald)`,
  "(?:vamos|iremos) (?:reembolsar|devolver|creditar)",
]);
/** Falam de dinheiro sem o prometer: tiram-se antes de ler a frase. */
const NOT_MONEY =
  /(?:politic\p{L}*|condizioni|richiest[ae]|domanda) d[ie]l? ?(?:reso e )?(?:rimborso|credito)|refund (?:policy|request)|request for a refund|(?:rückerstattungs|erstattungs)(?:richtlinie|anfrage)\p{L}*|terugbetalings(?:beleid|verzoek)|(?:política|pedido) de reembolso|codice \S+[^.]{0,40}sconto/giu;
/** Prazos e cortesias que parecem condições: «appena possibile», «dopo 5 giorni», «se ha domande». */
const NOT_CONDITION =
  /(?:non )?appena possibile|as soon as possible|so ?(?:bald|schnell) wie möglich|zo (?:snel|spoedig) mogelijk|assim que possível|(?:dopo|after|nach|na|após) (?:circa |about |etwa |ongeveer )?\d+|(?:se ha|if you have|wenn sie|als u|se tiver)[^.,]{0,20}(?:domande|dubbi|questions|fragen|vragen|dúvidas)[^.,]*|(?:quando|una volta che|once|when|sobald|zodra) (?:il|the|die|de|het|o) (?:rimborso|credito|refund|credit|erstattung|gutschrift|terugbetaling|tegoed|reembolso)/giu;
/** A frase propõe, põe uma condição ou pergunta: ainda não há dinheiro dado como certo. */
const OPEN =
  /\?\s*$|(?<![\p{L}])(?:dopo|quando|una volta|solo se|se|appena|qualora|in caso|oppure|propon\p{L}*|propost[ae]|propor\p{L}*|offri\p{L}*|offert[ae]|opzion[ei]|a sua scelta|restano validi|già ricevut[oaie]|already received|bereits erhalten|al ontvangen|já recebid[oa]|resta valid[oa]|confermi|risponda|ci faccia sapere|preso nota (?:anche )?che|after|once|when|if|as soon as|let us know|offer\p{L}*|option|nachdem|sobald|wenn|falls|angebot|anbieten|bieten wir|option|nach (?:erhalt|eingang)|na ontvangst|zodra|indien|als (?:u|je|het|de)|aanbod|aanbieden|bieden|após|depois|quando|caso|propomos|oferecemos)(?![\p{L}])|refund[^.]{0,60}(?<![\p{L}])or(?![\p{L}])[^.]{0,40}credit|(?:erstattung)[^.]{0,60}(?<![\p{L}])oder(?![\p{L}])[^.]{0,40}(?:gutschrift|guthaben)|terugbetaling[^.]{0,60}(?<![\p{L}])of(?![\p{L}])[^.]{0,40}(?:tegoed|krediet)/iu;
const REFUND_WORD = /(?<![\p{L}])(?:rimbors|accredit|credito|refund|reimburs|(?:store )?credit(?!\s*card)|(?:rück|zurück)?erstatt|gutschrift|gutgeschrieben|guthaben|terugbeta|teruggest|terugstort|betalen[^.]{0,60}(?<![\p{L}])terug|tegoed|reembols|crédito|creditar)/iu;

/**
 * O que o email diz ao cliente sobre o dinheiro. "feito": já foi dado, ou vai já a caminho. "duvida": fala dele sem ser
 * claramente uma proposta, uma condição ou uma recusa. null: não o dá como certo.
 * Reconhece frases, não intenções, e nunca as apanha todas: serve para avisar e escolher o botão em destaque. Quem decide
 * se o email espera pela devolução é ele, ao aprovar (waitsForMoney). Só o envio sem aprovação se guia por isto.
 */
export function moneyClaim(body: string): "feito" | "duvida" | null {
  // O ponto dos valores («12.40 €») não acaba a frase.
  const text = body.replace(/https?:\/\/\S+/g, " ").replace(/(\d)\.(?=\d)/g, "$1,").replace(NOT_MONEY, " ");
  let doubt = false;
  for (const s of sentences(text)) {
    const hit = (re: RegExp) => {
      const m = re.exec(s);
      // «Abbiamo rimborsato, non deve restituire nulla»: só conta a negação junto do que se disse.
      return m !== null && !NEGATED.test(s.slice(Math.max(0, m.index - 12), m.index + m[0].length));
    };
    if (hit(PAID)) return "feito";
    const open = OPEN.test(s.replace(NOT_CONDITION, " "));
    if (!open && (hit(PAYING) || hit(REFUND_NOW))) return "feito";
    const m = REFUND_WORD.exec(s);
    if (m && !open && !NEGATED.test(s.slice(0, m.index + m[0].length + 25))) doubt = true;
  }
  return doubt ? "duvida" : null;
}

/** Fala do dinheiro como dado, ou deixa dúvida? */
export const repliesAsPaid = (body: string): boolean => moneyClaim(body) !== null;

/**
 * Frases de um email que prometem algo que nos custa dinheiro. Com uma compensação no caso, o reembolso tem o seu
 * próprio botão e o email espera por ele, se ele não disser o contrário (waitsForMoney): não conta aqui. Sem compensação
 * não há botão, por isso um dinheiro dado por feito pede o máximo antes de se aprovar.
 */
export function scanReplyPromises(body: string, compensationStatus: string | null = null): string[] {
  const covered = compensationStatus !== null;
  return sentences(body.replace(/https?:\/\/\S+/g, " ")).filter((s) => {
    if (!covered && moneyClaim(s) === "feito") return true;
    const refund = REFUND_NOW.test(s) && !covered && !CONDITIONAL.test(s);
    const ship = SHIP_AGAIN.test(s) && (ON_US.test(s) || !notOurs(s)) && !(CONDITIONAL.test(s) && !ON_US.test(s));
    const free = ON_US.test(s) && !STANDARD_SHIPPING.test(s);
    if (free && !NEGATED.test(s)) return true;
    return (refund || ship) && !NEGATED.test(s);
  });
}

/**
 * O máximo que o próprio caso já indica, ou null se não o diz sem margem para dúvidas (e então pergunta-se).
 * Só vale «CUSTO: até 7,50 €», com esse valor e essa menção a custos sozinhos no texto, ou «Sem custo.» sem valores.
 * «Custa dinheiro: X €» fica de fora: é o valor da própria compensação.
 */
export function costInCase(question: string): number | null {
  if ((question.match(/(?<![\p{L}])cust/giu) ?? []).length !== 1) return null;
  const amounts = question.match(/€|(?<![\p{L}])(?:eur|euros?)(?![\p{L}])/giu) ?? [];
  if (!amounts.length) return /^\s*sem custos?(?: para nós)?\s*\./iu.test(question) && !/\d/.test(question.replace(/#\d+/g, "")) ? 0 : null;
  if (/(?<![\p{L}])(?:cada|por (?:par|artigo|peça|unidade))(?![\p{L}])/iu.test(question)) return null;
  const m = /(?:^|[.?!\n])\s*CUSTO:\s*até\s+(\d+(?:[.,]\d{1,2})?)\s*€(?=\s*(?:\.|$))/u.exec(question);
  return m && amounts.length === 1 ? parseLocaleNumber(m[1]) : null;
}

/* ---------------------------------------------------------------- Shopify pelo conector */

/** Operações do Shopify que devolvem, dão ou gastam dinheiro. Pelo conector ninguém escreve o valor nem confirma. */
const MONEY_MUTATIONS =
  /\b(refundCreate|returnRefund|returnProcess|orderCancel|orderCreate|draftOrderComplete|orderMarkAsPaid|orderCreateManualPayment|storeCreditAccountCredit|giftCardCreate|giftCardCredit|appPurchaseOneTimeCreate|appSubscriptionCreate|appSubscriptionLineItemUpdate)\b/g;

export function moneyMutations(query: string): string[] {
  const code = query.replace(/#.*$/gm, "");
  return /\bmutation\b/i.test(code) ? [...new Set(code.match(MONEY_MUTATIONS) ?? [])] : [];
}
