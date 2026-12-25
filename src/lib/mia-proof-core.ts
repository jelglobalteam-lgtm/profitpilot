/**
 * O que não se pergunta à Mia sem prova (Emanuel, 25/12/2026: a tabela de medidas já estava na cotação e pediu-se na mesma).
 * Três travões, pelo texto do pedido: tabela de medidas sem se terem aberto as imagens da cotação aceite; troca que pergunta
 * stock, preço ou se ainda é possível; e dizer-lhe que temos o contacto do transportador. O pedido fica segurado como os que
 * esperam por revisão (mia-asked.ts). Regra escrita: ficheiro 22, MENSAGENS À MIA: SÓ A ENCOMENDA, ponto 7.
 */
import { askedHash, subjects, type AskedItem, type GroupMessage } from "@/lib/mia-asked-core";

export const PROOF_KINDS = ["tabela", "troca", "transportador"] as const;
export type ProofKind = (typeof PROOF_KINDS)[number];

/** O que deixou passar o pedido. Vale só para o texto com esta impressão. */
export type AskProof = { hash: string; kinds: string[]; note: string; by: string; at: Date };

const POINT = /^\s*\d{1,2}[.)]\s+/;
/** Os pontos de uma mensagem numerada; sem numeração é um só. Para os testes, as ligações saem: têm «?» e palavras que não são do pedido. */
const points = (raw: string) => rawPoints(raw).map((p) => p.replace(/https?:\/\/\S+/g, (u) => (/[?&]variant=/.test(u) ? " [variante] " : " ")));
function rawPoints(text: string): string[] {
  const out: string[] = [];
  let numbered = 0;
  for (const line of text.split("\n")) {
    if (POINT.test(line)) numbered++;
    if (POINT.test(line) || !out.length) out.push(line.replace(POINT, ""));
    else out[out.length - 1] += `\n${line}`;
  }
  return numbered >= 2 ? out : [text];
}

const sentences = (point: string) => point.split(/(?<=[.!?])\s+|\n/).map((s) => s.trim()).filter(Boolean);

const ASKS = /\?|(?<!\p{L})(?:please|send|share|provide|give|need|tell|confirm|let us know|if|envi\p{L}+|mand\p{L}+|partilh\p{L}+|precis\p{L}+|indi(?:que|quem|car)|dig\p{L}+|avis\p{L}+|pod(?:e|em|iam?)|por favor|se)(?!\p{L})/iu;

/** Uma tabela nomeada é um pedido, salvo quando se fala de uma que já existe. */
const CHART = /\bsiz(?:e|ing)[ -]?(?:chart|table|guide|list)s?\b|\bchart with (?:the )?(?:sizes|measurements)\b|\btabelas? d[eoa]s? (?:medidas|tamanhos)\b|\bguia de tamanhos\b|\bsiz(?:e|ing)s? (?:info(?:rmation)?|details|in (?:cm|centimet|inches))|\btamanhos? em (?:cm|centímetros)/i;
const HAVE_CHART = /\byou (?:already )?(?:sent|gave|shared)|(?<!\p{L})que (?:nos )?(?:enviou|enviaram|mandou)(?!\p{L})|\b(?:match(?:es|ed)?|corresponds? (?:to|with)|according to|based on|differs? from|different from|(?:thank you|thanks) for) (?:\p{L}+ ){0,4}siz(?:e|ing)[ -]?(?:chart|table|guide)|(?<!\p{L})(?:segundo a|corresponde\p{L}* a?[àao]|obrigad[oa] pel[ao]|de acordo com [ao]) (?:\p{L}+ )?(?:tabela|guia)/iu;
const MEASURES = /\b(?:measurements?|measures|dimensions|medidas|dimensões)\b/i;
const BODY = /(?<!\p{L})(?:chest|bust|shoulders?|sleeves?|waist|hips?|insole|inseam|foot length|peito|ombros?|mangas?|cintura|anca|palmilha)(?!\p{L})/iu;
const LENGTHS = /(?<!\p{L})(?:cm|inches|width|length|long|wide|largura|comprimento|size|tamanho)(?!\p{L})/iu;
const PARCEL = /\b(?:parcel|package|box|pacote|caixa|embalagem)\b/i;
const FITS = /\bsizes? (?:fits?|runs?|corresponds?)\b|\bruns? (?:small|large|big)\b|\btrue to size\b|\b(?:which|what) size (?:should|would|fits|is right|do you recommend)\b|\brecommended (?:weight|height|size)\b|\bpeso recomendado\b|\b(?:que|qual) (?:o )?tamanho (?:deve|recomenda|serve)/i;

const asksTable = (point: string) =>
  sentences(point).some((s) => (CHART.test(s) && !HAVE_CHART.test(s)) || (ASKS.test(s) && (FITS.test(s) || (BODY.test(s) && LENGTHS.test(s)) || (MEASURES.test(s) && !PARCEL.test(s)))));

/** «Replacement» é um reenvio do mesmo artigo e «not an exchange» diz que não é troca. */
const CHANGE = /(?<!\p{L})(?:(?<!(?:not|n['’]t)(?: been)? )chang\p{L}*|swap\p{L}*|(?<!not an )exchang\p{L}*|replac(?!ements?(?!\p{L}))\p{L}*|switch\p{L}*|(?<!não é (?:uma )?)tro[cq]\p{L}+|mud(?:ar|em|ado|ada|e)|alter\p{L}+|substitu\p{L}+|instead of|em vez d[eoa]s?)(?!\p{L})/iu;
/** Recebeu «M em vez de L»: é um erro no envio, não um pedido de troca. */
const MISTAKE = /(?<!\p{L})(?:received|got|(?:you|they|supplier|warehouse)(?: have| has|['’]ve)? (?:sent|delivered)|(?:was|were|has been) (?:sent|delivered) (?:with|in)|wrong|recebeu|receberam|enviaram|veio|errad[oa])(?!\p{L})[^.?!]*(?:instead of|em vez d)/iu;
const INSTEAD = /(?<!\p{L})(?:instead of|em vez d[eoa]s?)(?!\p{L})/giu;
const changes = (s: string) => CHANGE.test(MISTAKE.test(s) ? s.replace(INSTEAD, " ") : s);
const NOT_ITEM = /(?<!\p{L})(?:address|phone|carrier|courier|morada|endereço|telefone|transportador\p{L}*|exchange rate)(?!\p{L})/iu;
const ITEM = /\[variante\]|\b\d{4,6}-[A-Z]\b|(?<!\p{L})(?:sizes?|colou?rs?|variants?|tamanhos?|cor|cores|variantes?)(?!\p{L})|\/ ?(?:\d?X{0,3}[SL]|M|\d{2})\b|(?<!\p{L})(?:from|to|de|para|por|pel[oa]|instead of) (?:an? |[oa] |uma? )?(?:\d?X{0,3}[SL]|M)(?!\p{L})/iu;
const STOCK_OR_PRICE = /(?<!\p{L})(?:stock|available|availability|dispon[ií]ve(?:l|is)|disponibilidade|prices?|costs? more|cost difference|difference in (?:the )?cost|how much|preços?|quanto|custa(?:r|rem|m)? mais|custar? mais)(?!\p{L})/iu;
const STILL = /\bstill (?:be )?(?:possible|changed?|swapped|swap)\b|\bis (?:it|this|that) (?:still )?possible\b|(?<!\p{L})(?:possible|possível) ?\?|\bainda (?:vai|vamos|estamos) a tempo\b|\bainda (?:é|for|seja) possível|\bainda (?:se )?pode(?:m)?(?: ser)? (?:tro[cq]|mud|alter)|\bainda dá(?!\p{L})|\btoo late\b|\bcan (?:we|it|they|this|that|the customer|the item)\b[^.?!]*\b(?:chang|swap|exchang|switch|replac)/iu;
/** Perguntar se há, sem dizer «stock». */
const IN_HAND = /\bif (?:you|there|they)(?:'ve| still)? (?:have|is|are|got)\b|\bif (?:it|this|that) exists\b|\bdo you (?:still )?have\b|(?<!\p{L})(?:se (?:ainda )?(?:houver|tiver(?:em)?|existir)|se há|há (?:\d?X{0,3}[SL]|M)|têm|existe)(?!\p{L})/iu;

const asksSwap = (point: string) => {
  const all = sentences(point);
  // Se o ponto também fala da morada, «change it» pode ser a morada: a própria frase tem de dizer o artigo.
  const other = NOT_ITEM.test(point);
  return ITEM.test(point) && all.some((s) => changes(s) && !NOT_ITEM.test(s) && (!other || ITEM.test(s))) && all.some((s) => ASKS.test(s) && !NOT_ITEM.test(s) && (STOCK_OR_PRICE.test(s) || STILL.test(s) || (IN_HAND.test(s) && !/\b(?:fee|questions?|problems?|taxa)\b/i.test(s))));
};

const WE_HAVE = /(?<!\p{L})(?:(?:we|I)(?:'ve|’ve)?(?: (?:already|now|also|just|still|can|could|will|have))* (?:have|got|gave|given|sent|shared|passed|provided|forwarded|give|send|share|provide|forward)|(?:we|I)(?:'ve|’ve) got|(?:the )?customer (?:already |now )?(?:has|was given)|here(?:'s|’s| is| are)|temos|tenho|demos|dei|enviámos|partilhámos|podemos (?:dar|enviar|partilhar)|(?:aqui|segue) (?:está|vai|o)|o cliente (?:já )?tem)(?!\p{L})/iu;
const CARRIER_NAMES = "carriers?|couriers?|last mile|local depot|gofo|imile|poste|4px|brt|gls|sda|dhl|royal mail|evri|transportador(?:a|es|as)?";
const CARRIER = new RegExp(`(?<!\\p{L})(?:${CARRIER_NAMES})(?!\\p{L})`, "iu");
const CONTACT = new RegExp(`(?<!\\p{L})(?:phones?|telephones?|contacts?|number (?:of|for) the (?:carrier|courier)|(?:${CARRIER_NAMES})(?:'s|’s)? numbers?|telefones?|contactos?|número d[oa] (?:${CARRIER_NAMES}))(?!\\p{L})`, "iu");
/** «The GOFO contact is …» também lho diz. */
const CONTACT_IS = new RegExp(`(?<!\\p{L})(?:${CARRIER_NAMES})(?:'s|’s)? (?:phone|telephone|contact)(?: number)?(?: is(?!\\p{L})(?! (?:wrong|not|the one you))|: ?\\+?\\d)`, "iu");
/** O telefone do cliente pode ir, os contactos que ela nos deu também, e dizer que não o temos é pedi-lo. */
const NOT_OURS =
  /(?:customer|client)(?:'s|’s)(?: \p{L}+)? (?:phone|telephone|contact)|(?:telefone|contacto) d[oa] cliente|you (?:already )?(?:gave|sent|shared)|que nos deu|(?:have|has|got) (?:no|not (?:a|any|the))(?!\p{L})(?![^.?!]*\b(?:but|and) (?:we|I|the customer) (?:have|has|got)\b)|(?:don['’]t|do not|doesn['’]t) have|(?<!\p{L})não (?:temos|tenho|tem)(?!\p{L})|(?:gave|given|sent|provided|passed) (?:the )?(?:carrier|courier|gofo|imile)(?:'s|’s)?(?! (?:phone|telephone|contact))/iu;
/** «Contact» como verbo não é um contacto. */
const VERB = /\b(?:will|to|can|could|please|should|must|may|and|or) contact\b/gi;

const offersContact = (point: string) =>
  sentences(point.replace(VERB, " ")).some((s) => !NOT_OURS.test(s) && (CONTACT_IS.test(s) || (WE_HAVE.test(s) && CONTACT.test(s) && CARRIER.test(s))));

const ALL_TESTS: Record<ProofKind, (point: string) => boolean> = { tabela: asksTable, troca: asksSwap, transportador: offersContact };

/** O português de um lembrete com texto próprio pode ainda ser o da pergunta original: aí só conta o inglês. */
type Ask = Pick<AskedItem, "text" | "textPt" | "followUp">;
const texts = (i: Ask) => (i.followUp ? [i.text] : [i.text, i.textPt]);

/** O que o pedido tem de provar, ou deixar de dizer, antes de poder ser aprovado. */
export const proofNeeds = (i: Ask): ProofKind[] => PROOF_KINDS.filter((k) => texts(i).some((t) => points(t).some(ALL_TESTS[k])));

/** De que se pede a tabela: as encomendas dos pontos que a pedem e, nos pontos sem encomenda, os produtos das ligações. */
export function tableSubjects(i: Ask): { orders: string[]; links: string[]; text: string } {
  const asking = rawPoints(i.text).filter((_, n) => asksTable(points(i.text)[n]));
  const from = asking.length ? asking : [i.text];
  const links = from.filter((p) => !subjects(p).orders.length).flatMap((p) => [...p.matchAll(/\/products\/([a-z0-9-]+)/gi)].map((m) => m[1].toLowerCase()));
  const text = from.join("\n");
  return { orders: subjects(text).orders, links: [...new Set(links)], text };
}

/** O artigo da encomenda é o produto da cotação? A parte traz «nome / variante». */
export const sameProduct = (item: string, name: string): boolean => {
  const norm = (t: string) => t.toLowerCase().replace(/\s+/g, " ").trim();
  return Boolean(name.trim()) && (norm(item) === norm(name) || norm(item).startsWith(`${norm(name)} /`));
};

export const missingProof = (i: Ask, proof: Pick<AskProof, "hash" | "kinds"> | null | undefined): ProofKind[] => {
  const ok = proof && proof.hash === askedHash(i) ? proof.kinds : [];
  return proofNeeds(i).filter((k) => !ok.includes(k));
};

/** Para quem aprova. */
export const PROOF_WHY: Record<ProofKind, string> = {
  tabela: "Pede uma tabela de medidas e ainda não está provado que a cotação aceite não a tem",
  troca: "Pede uma troca e pergunta stock, preço ou se ainda é possível, o que se vê na PrimeFlow",
  transportador: "Diz à Mia que temos o contacto do transportador, que foi ela que nos deu",
};

/** Para o Claude, em whatsapp_mia_check_pending. */
export const PROOF_TODO: Record<ProofKind, string> = {
  tabela:
    "Abrir TODAS as imagens da cotação aceite (primeflow_products, depois primeflow_conversation com images=true e image_from até ao fim). Se alguma tiver uma tabela, mesmo só por peso, usar essa e gravar 'retirado'. " +
    "Se nenhuma tiver, gravar 'por_perguntar' com 'provas': o servidor confirma que foram abertas.",
  troca: "Ver stock e preço na PrimeFlow e gravar 'corrigido', só com o artigo novo e a ligação da variante, sem perguntar stock, preço nem se ainda é possível. Se for falso alarme, 'por_perguntar' com 'libertar'.",
  transportador: "Gravar 'corrigido' sem dizer que temos ou demos o contacto do transportador. Se for falso alarme, 'por_perguntar' com 'libertar'.",
};

/** O que segura o pedido, na mesma lista das mensagens do grupo por comparar. */
export function proofBlocks(i: AskedItem, proof: Pick<AskProof, "hash" | "kinds"> | null | undefined): GroupMessage[] {
  return missingProof(i, proof).map((k) => ({ id: `prova:${k}`, msgId: "", at: i.readyAt, seenAt: null, from: "App", kind: "prova" as const, text: PROOF_WHY[k] }));
}

export const blockedProofs = (blocking: GroupMessage[]): ProofKind[] => PROOF_KINDS.filter((k) => blocking.some((b) => b.id === `prova:${k}`));

/** Uma razão com menos do que isto não explica nada a quem aprova. */
export const MIN_REASON = 15;

/** A mesma imagem em leituras diferentes: a ligação muda de cada vez e o número depende do filtro por fornecedor. */
export type QuoteImages = {
  productId: number;
  name: string;
  shop: string;
  /** Fornecedor da cotação aceite; vazio = o produto não tem cotação aceite. */
  accepted: string;
  /** Todas as imagens que a conversa tem agora. */
  images: string[];
};

export type OpenedImages = { at: Date; shown: string[] };

/** Aberturas mais antigas do que isto já não provam nada. */
export const OPENED_MAX_AGE_MS = 72 * 3_600_000;

/** Foram abertas todas as imagens que a conversa tem agora? Devolve o que falta, ou null. shops: lojas de que o pedido fala. */
export function tableProofError(q: QuoteImages, opened: OpenedImages[], shops: string[], now: Date): string | null {
  const id = `produto ${q.productId}`;
  if (!q.accepted) return `O ${id} não tem cotação aceite na PrimeFlow: indicar o da loja certa, com cotação aceite. Sem cotação, não se pergunta à Mia.`;
  if (shops.length && !shops.includes(q.shop)) return `O ${id} é de outra loja (${q.shop}): abrir a cotação da loja de que o pedido fala.`;
  const recent = opened.filter((o) => now.getTime() - o.at.getTime() < OPENED_MAX_AGE_MS);
  if (!recent.length) return `As imagens da cotação do ${id} não foram abertas nos últimos 3 dias: primeflow_conversation com images=true.`;
  const seen = new Set(recent.flatMap((o) => o.shown));
  const left = q.images.filter((k) => !seen.has(k)).length;
  return left ? `Faltam abrir ${left} de ${q.images.length} imagens da cotação do ${id}: primeflow_conversation com images=true e image_from. Se não abrirem, não se pede a tabela.` : null;
}

/** O que quem aprova lê sobre a prova. */
export const tableProofNote = (q: QuoteImages, seen: string) =>
  `Cotação aceite de ${q.name || `produto ${q.productId}`} (${q.accepted}): ${q.images.length ? `${q.images.length} ${q.images.length === 1 ? "imagem aberta" : "imagens abertas"}` : "não tem imagens"}, sem tabela. ${seen}`.trim();
