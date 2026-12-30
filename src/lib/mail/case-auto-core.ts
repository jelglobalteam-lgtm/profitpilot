/**
 * Envio sem aprovação dos templates n.º 1, «Estado da encomenda dentro do prazo (expedida)», e n.º 13, «Atraso ou
 * envio parado» (decisões do Emanuel, 22/12/2026): podem sair sozinhos em todas as encomendas, menos nas de quem
 * pediu o cancelamento, a quem não se fala da expedição. O n.º 13 promete notícias: a garantia está em cs-promise.ts.
 *
 * Aqui só se retém: qualquer dúvida devolve um motivo e a resposta fica «Para aprovar», como antes.
 * Este ficheiro não fala com a base de dados nem com a rede, para se poder testar.
 */

import { promisesNews } from "@/lib/cs-promise";
import { AUTONOMY_THRESHOLD } from "@/lib/cs-template-count";
import { templateAutoState } from "@/lib/cs-auto-templates";
import { mailOffTopic, offTopic, topicOf } from "@/lib/mail/case-auto-topic";
import { lastKnownEmail, latestReceived, type SendCase, type Thread, type TimelineEntry } from "@/lib/mail/case-send-core";

/** Os templates que este ficheiro verifica; os outros estão em case-auto-replies.ts. */
const STATUS_TEMPLATES: readonly number[] = [1, 13];

export type AutoTemplate = {
  number: number;
  autoSend: boolean;
  alwaysManual: boolean;
  deleted: boolean;
  approvedClean: number;
};

/** O que interessa de um caso (este ou outro da mesma pessoa ou encomenda, também resolvido ou apagado). */
export type AutoCaseText = {
  id: string;
  orderNumber: string;
  issueType: string;
  templateLabel: string;
  threat: boolean;
  /** Palavras do cliente: emails originais e traduzidos. */
  customerText: string;
  /** Tudo o que o caso diz: cronologia, pedidos, notas e perguntas. */
  allText: string;
};

export type AutoContext = {
  template: AutoTemplate | null;
  classification: string;
  decisionQuestion: string;
  managerNote: string;
  hasCompensation: boolean;
  hasPfDispute: boolean;
  followUpOpen: boolean;
  /** O código de desconto por atraso já foi dado a esta pessoa. */
  discountGiven: boolean;
  /** Último email do cliente, como está no caso (original e tradução). */
  lastEmail: string;
  /** Só o original, sem a tradução: é nele que se vê se o cliente pede mais alguma coisa. */
  lastOriginal: string;
  /** O caso já tem fotografias do cliente. */
  hasPhotos?: boolean;
  /** O Emanuel escalou esta encomenda: nada sai sem ele decidir. */
  escalated?: boolean;
  own: AutoCaseText;
  related: AutoCaseText[];
};

export type AutoOrder = {
  name: string;
  email: string;
  createdAt: Date;
  cancelled: boolean;
  refunded: boolean;
  anyDispute: boolean;
  fulfillmentStatus: string;
  fulfillments: { createdAt: Date; displayStatus: string; tracking: string[] }[];
  /** Só lido para o template n.º 49: aviso do Shopify na morada e se já saiu algum pedido de confirmação. */
  address?: { warning: boolean; asked: boolean };
};

/** O que a PrimeFlow diz de cada parte; `event` é a hora do último evento e `day` o dia como o transportador o mostra. */
export type AutoPart = { status: string; tracking: string; localTracking: string; event: Date | null; eventText: string; day: { day: number; month: number } | null };

/** Emails do cliente em todas as pastas, incluindo o Lixo. `complete` false: não se leu tudo. */
export type CustomerMail = {
  complete: boolean;
  /** `quoted`: o que vem a partir do texto citado; `files`: traz anexos. */
  emails: { date: Date; subject: string; text: string; quoted?: string; files?: boolean }[];
};

export const plain = (s: string) =>
  s
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .replace(/[’‘`´]/g, "'")
    .replace(/\s+/g, " ")
    .toLowerCase();

/** Pedido de cancelamento em italiano, alemão, neerlandês, inglês e português, também por outras palavras. */
const CANCEL = [
  /cancel|annul|anular|anulac|storn|disdett|disdir|disdic|revoc|revok|recess|recedere|rescind|desist/,
  /widerruf|widerruc|rucktritt|zurucktret|zuruckzieh|abbestell|herroep|afzien|afbestel|intrekken|withdraw/,
  /rinunci|ripensa|ripensament|ci ho ripensato|cambiato idea|changed? my mind|mudei de ideias|van gedachten veranderd|anders uberlegt/,
  /non (?:\S+ ){0,4}(?:piu)\b(?=.{0,40}(?:interess|serv|vogli|vuol|desider|ordin|acquist))/,
  /non (?:(?:lo|la|li|le|mi|ne|ci) )*(?:vogli\S*|vuol\S*|vorre\S*|desider\S*|interess\S*|serv\S*|intend\S*)(?: \S+){0,4} piu\b/,
  /\bnon (?:(?:lo|la|li|le) )(?:vogli\S*|desider\S*)/,
  /\b(?:blocc|ferm|sospend|interromp|elimin|togli)\S* (?:\S+ ){0,3}(?:ordin|acquist|spedizion|pacc|invi)/,
  /non (?:\S+ ){0,2}(?:sped|invi|mand)(?:ite|iate|are|ire|isca|iscano|ino)\w*/,
  /(?:nicht|kein\w*) (?:\S+ ){0,3}(?:mehr|will|mochte|verschick\w*|versend\w*|liefern)/,
  /(?:will|mochte|brauche) (?:\S+ ){0,4}(?:nicht|kein\w*)\b/,
  /niet (?:\S+ ){0,2}meer|(?:wil|hoef) (?:\S+ ){0,4}niet\b|niet (?:\S+ ){0,2}(?:versturen|verzenden|opsturen)/,
  /no longer (?:\S+ ){0,2}(?:want|need|require|interested)|(?:don'?t|do not) (?:\S+ ){0,2}(?:want|need|ship|send)|(?:stop|halt) (?:\S+ ){0,3}(?:order|shipment|delivery)|call off/,
  /(?:nao|ja nao) (?:\S+ ){0,2}(?:quer|pretend|precis|interess|envi)|(?:parar|travar|bloquear|suspender) (?:\S+ ){0,3}(?:encomenda|envio)/,
];

export const asksCancel = (s: string) => {
  // «l'ordine» conta como duas palavras.
  const t = plain(s).replace(/\b([dl]|un|[a-z]+ll)'(?=\w)/g, "$1' ");
  return CANCEL.some((r) => r.test(t));
};

/** O mesmo nas nossas notas e emails: só palavras que não deixam dúvida, porque as notas falam de tudo («não quer uma previsão»). */
const NOTE_CANCEL =
  /cancel|annul|\banul|storn|disdett|disdic|desist|rinunci|ripensa|widerruf|rucktritt|abbestell|herroep|withdraw|ja nao (?:\S+ ){0,2}(?:quer|pretend|precis|interess)|nao (?:a |o )?(?:quer|pretende)\w* (?:mais|receber|ficar|a encomenda|o artigo|os artigos|o casaco)|mudou de ideias/;
export const notesCancel = (s: string) => NOTE_CANCEL.test(plain(s));

/** Ameaça, contestação de pagamento, reembolso ou insulto nas palavras do cliente. */
const RISK =
  /avvocat|legale|legali|denunc|querel|tribunal|polizi|carabinier|guardia di finanza|consumator|truff|frod|imbrogl|ladr|vergogn|schif|incapac|incompetent|contesta|chargeback|charge back|dispute|disputa|paypal|\bbanca\b|recension|trustpilot|rimbors|soldi indietro|anwalt|rechtlich|anzeige|polizei|betrug|betrueg|verbraucher|ruckbuch|ruckerstatt|erstatt|geld zuruck|unverschamt|bewertung|advocaat|juridisch|aangifte|politie|oplicht|consumentenbond|terugboek|terugbetal|geld terug|schande|klacht|lawyer|solicitor|legal|police|fraud|scam|trading standards|refund|money back|complain|disgrace|review|advogad|queixa|burla|reembols|fraude|vergonha/;
export const hasRisk = (s: string) => RISK.test(plain(s));

/** O último email também fala de outra coisa: troca, tamanho, devolução, morada, pagamento, defeito. */
const OTHER_TOPIC =
  /tagli|cambi|modific|sostitu|restitu|\bres[oi]\b|indirizz|\bvia \w|pagar|pagament|fattur|bonific|contrassegn|difett|rott[oaie]\b|sbagliat|errat|mancan|colore|scont|dogana|cina\b|natale|regalo|grosse|umtausch|andern|anderung|adresse|rucksend|ruckgabe|retour|bezahl|rechnung|defekt|falsch|fehlt|farbe|rabatt|zoll\b|china\b|weihnacht|geschenk|\bmaat\b|ruil|wijzig|adres|betaal|betal|factuur|kapot|verkeerd|ontbre|kleur|korting|douane|kerst|cadeau|\bsize|exchang|return|chang|address|\bpay|invoice|broken|wrong|missing|colou?r|discount|customs|christmas|gift/;
const ASKS_STATUS =
  /ordin|pacc|spedi|sped|consegn|arriv|traccia|ricev|notizi|bestell|paket|liefer|versand|versend|verschick|sendung|ankomm|angekomm|erhalt|pakket|lever|verzend|verzond|bezorg|ontvang|order|parcel|package|deliver|ship|dispatch|track|receiv/;

/** Palavras que o template não tem: ofertas, promessas, desculpas, trocas, devoluções, armazém. */
const OFF_TEMPLATE =
  /rimbors|scont|tagli|cambi|modific|sostitu|restitu|\bres[oi]\b|annul|cancell|magazzin|\bcina\b|fornitor|scus|ritard|gratis|omaggio|credit|verific|controll|garant|natale|\bieri\b|\boggi\b|domani|erstatt|rabatt|gutschein|grosse|umtausch|ruckgabe|rucksend|storn|\blager|china|lieferant|entschuldig|verspat|pruf|weihnacht|gestern|\bheute\b|\bmorgen\b|terugbetal|korting|\bmaat\b|ruil|retour|magazijn|leverancier|excuus|excuses|vertrag|controler|kerst|gisteren|vandaag|refund|discount|\bsize|exchang|return|cancel|warehouse|supplier|sorry|apolog|delay|check|guarant|christmas|yesterday|\btoday\b|tomorrow/;

/** Frases do template: agradecimento, expedida, rastreio, prazo e «ficamos ao dispor». Qualquer outra retém. */
const TEMPLATE_SENTENCES: Record<string, RegExp> = {
  IT: /ringrazi|grazie|sped(?:it|izion)|tracciament|seguir|7 ?(?:-|a) ?15 giorni|tempi previst|disposizion/,
  DE: /dank|versendet|verschickt|versandt|sendungs|verfolg|7 ?(?:-|bis) ?15 (?:werk|arbeits)tag|verfugung/,
  NL: /bedank|dank|verzonden|verstuurd|track|volgen|7 ?(?:-|tot) ?15 werkdag|beschikking|vragen/,
  EN: /thank|shipped|dispatched|track|follow|7 ?(?:-|to) ?15 (?:working|business) days|assist|disposal|hesitate/,
};
/** Template n.º 13: além das frases de cima, o estado do envio, o atraso, o código 20RIVA e a promessa de notícias. */
const DELAY_SENTENCES: Record<string, RegExp> = {
  IT: /in transito|in viaggio|ultimo aggiornamento|pacco|corriere|attesa|ritard|scus|disagio|20riva|aggiorn|ricontatt|scriveremo|novita|verific|controll/,
  DE: /unterwegs|letzte\w* (?:aktualisierung|status)|paket|zusteller|wartezeit|verspat|entschuldig|20riva|melden|sobald|pruf/,
  NL: /onderweg|laatste (?:update|status)|pakket|vervoerder|wachttijd|vertrag|excuses|20riva|contact|zodra|hoogte|controler/,
  EN: /in transit|on its way|latest update|parcel|package|carrier|wait|delay|apolog|sorry|20riva|as soon as|check/,
};
const DELAY_ALLOWED = /^(?:scus|ritard|verific|controll|scont|verspat|entschuldig|pruf|rabatt|vertrag|excuses|controler|korting|sorry|apolog|delay|check|discount)$/;
const DELIVERY_WINDOW = /\b7 ?(?:-|a|bis|tot|to) ?15\b/;

const MONTHS: Record<string, string[]> = {
  IT: ["gennaio", "febbraio", "marzo", "aprile", "maggio", "giugno", "luglio", "agosto", "settembre", "ottobre", "novembre", "dicembre"],
  DE: ["januar", "februar", "marz", "april", "mai", "juni", "juli", "august", "september", "oktober", "november", "dezember"],
  NL: ["januari", "februari", "maart", "april", "mei", "juni", "juli", "augustus", "september", "oktober", "november", "december"],
  EN: ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"],
};

const TRACK_HOST: Record<string, string[]> = {
  "rivasylt-it": ["riva-sylt.it"],
  "rivasylt-de": ["riva-sylt.it", "rivasylt.de"],
  "essenza-vera": ["essenzavera.it"],
  "marlow-and-co": ["marlowandco.uk"],
  "monique-amsterdam": ["moniqueamsterdam.nl"],
};

const DAY = 86_400_000;
/** Limite da política, contado desde a encomenda (ficheiro 09): depois disso a resposta é outra. */
const MAX_ORDER_DAYS = 15;
/** Um atraso maior do que isto é do Emanuel. */
const MAX_DELAY_DAYS = 30;
/** Sem movimento além destes dias pede-se primeiro à Mia (ficheiro 22, ponto 2g). */
const MAX_INFO_DAYS = 5;
const MAX_STILL_DAYS = 8;
const SHIP_DATE_DAYS = 3;
const FINAL_OR_FAILED = /DELIVERED|ATTEMPTED|FAILURE|PICKUP|PICKED_UP|CANCELED|CANCELLED|RETURN/;

export const orderDigits = (s: string): string[] => s.match(/\d{3,}/g) ?? [];
const entryText = (e: TimelineEntry) => `${e.summary ?? ""}${e.text ?? ""}`.trim();

const zoned = (d: Date, zone: string) => {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: zone, day: "numeric", month: "numeric", year: "numeric" }).formatToParts(d);
  const n = (t: string) => Number(p.find((x) => x.type === t)!.value);
  return { day: n("day"), month: n("month"), utc: Date.UTC(n("year"), n("month") - 1, n("day")) };
};

/** O template tem o envio automático ligado e o caso ainda espera por uma decisão. */
export function autoTemplateBlocker(c: SendCase, t: AutoTemplate | null): string | null {
  if (c.mustChoose) return "falta a Laura escolher uma das opções deste caso.";
  if (!t || t.deleted) return "não está ligada a um template.";
  const state = templateAutoState(t);
  if (state === "nao_preparado") return `o template #${t.number} não tem envio automático preparado.`;
  if (state === "sempre_manual" || !t.autoSend) return `o envio automático do template #${t.number} está desligado.`;
  if (state === "faltam_aprovacoes") return `o template #${t.number} ainda não tem ${AUTONOMY_THRESHOLD} aprovações sem edição.`;
  if (c.decision) return `o caso já tem uma decisão («${c.decision}»).`;
  if (c.status !== "para_aprovar") return `está em «${c.status}».`;
  return null;
}

export const escalatedBlocker = (ctx: Pick<AutoContext, "escalated">): string | null => (ctx.escalated ? "está escalado: espera uma decisão." : null);

/** A proposta foi rejeitada e o cliente não escreveu depois disso. */
export function rejectedSince(c: SendCase, known: number): boolean {
  return c.timeline.some((e) => /^Rejeitado\b/i.test(entryText(e)) && !(new Date(e.at ?? NaN).getTime() < known));
}

/** Motivos que se veem só pela base de dados, para os templates n.º 1 e n.º 13. */
export function autoCaseBlocker(c: SendCase, ctx: AutoContext): string | null {
  const off = autoTemplateBlocker(c, ctx.template);
  if (off) return off;
  const t = ctx.template!;
  if (!STATUS_TEMPLATES.includes(t.number)) return `o template #${t.number} não tem envio automático preparado aqui.`;

  // Primeiro o cancelamento: é a exceção que o Emanuel pôs.
  const cancel = [ctx.own, ...ctx.related].find(
    (x) => x.issueType === "cancelamento" || notesCancel(`${x.templateLabel}\n${x.allText}`) || asksCancel(x.customerText),
  );
  if (cancel) {
    return cancel.id === ctx.own.id
      ? "o caso fala de cancelamento: não se fala da expedição a quem o pediu."
      : `há outro caso desta pessoa ou encomenda (${cancel.orderNumber || "sem número"}) que fala de cancelamento.`;
  }

  const delay = t.number === 13;
  if (ctx.classification !== "verde" && !(delay && ctx.classification === "amarelo")) return `a classificação é «${ctx.classification || "vazia"}».`;
  if (!["estado_encomenda", "rastreio", ...(delay ? ["atraso", "atraso_entrega"] : [])].includes(ctx.own.issueType)) return "o caso não é só uma pergunta sobre o estado da encomenda.";
  if (ctx.own.threat || ctx.related.some((x) => x.threat)) return "há uma ameaça registada.";
  if (ctx.hasCompensation) return "o caso tem uma compensação.";
  if (ctx.hasPfDispute) return "o caso tem uma disputa na PrimeFlow.";
  if (c.attachments.length) return "a resposta tem anexos.";
  if (ctx.decisionQuestion.trim()) return "há uma pergunta para o Emanuel.";
  if (ctx.managerNote.trim()) return "há uma nota do Emanuel.";
  if ([ctx.own, ...ctx.related].some((x) => hasRisk(x.customerText))) return "o cliente falou de reembolso, de contestar ou de queixa.";

  const last = plain(ctx.lastEmail);
  if (!last.trim()) return "falta o texto do último email do cliente.";
  if (OTHER_TOPIC.test(last)) return "o último email do cliente fala também de outro assunto.";
  if (!ASKS_STATUS.test(last)) return "não é claro que o último email pergunte pela encomenda.";

  const known = lastKnownEmail(c);
  if (Number.isNaN(known)) return "não se sabe a data do último email do cliente.";
  if (rejectedSince(c, known)) return "a proposta foi rejeitada depois do último email do cliente.";
  if (orderDigits(c.orderNumber).length !== 1) return "o caso não tem exatamente uma encomenda.";
  // Num seguimento prometido, o último email já teve resposta: contam os que vieram depois (autoMailBlocker).
  if (ctx.followUpOpen) return null;
  return ctx.lastOriginal.trim() ? offTopic(ctx.lastOriginal, topicOf(t.number), c) : "falta o texto original do último email do cliente.";
}

/** A encomenda, lida agora no Shopify. */
export function autoOrderBlocker(c: SendCase, o: AutoOrder | null, now: Date, template = 1): string | null {
  if (!o) return "não foi possível ler a encomenda no Shopify.";
  if (o.name.replace("#", "") !== orderDigits(c.orderNumber)[0]) return "a encomenda lida no Shopify é outra.";
  if (o.email.trim().toLowerCase() !== c.customerEmail.trim().toLowerCase()) return "o email do caso não é o da encomenda.";
  if (o.cancelled) return "a encomenda está cancelada no Shopify.";
  if (o.refunded) return "a encomenda tem um reembolso.";
  if (o.anyDispute) return "a encomenda tem uma disputa.";
  if (o.fulfillmentStatus !== "FULFILLED" || !o.fulfillments.length) return "a encomenda ainda não foi toda expedida.";
  if (o.fulfillments.some((f) => !f.tracking.length)) return "falta um código de rastreio no Shopify.";
  const bad = o.fulfillments.find((f) => FINAL_OR_FAILED.test(f.displayStatus));
  if (bad) return `o envio está em «${bad.displayStatus}».`;
  const max = template === 13 ? MAX_DELAY_DAYS : MAX_ORDER_DAYS;
  if (now.getTime() - o.createdAt.getTime() > max * DAY) return `a encomenda tem mais de ${max} dias.`;
  return null;
}

/** O Shopify não sabe se a encomenda chegou: o estado da entrega lê-se na PrimeFlow (ficheiro 22, ponto 2g). */
export function autoTransitBlocker(o: AutoOrder, parts: AutoPart[] | null, now: Date): string | null {
  if (!parts?.length) return "não foi possível ler o estado da entrega na PrimeFlow.";
  for (const p of parts) {
    if (!/^(in transit|waiting for tracking update)$/i.test(p.status.trim())) return `na PrimeFlow uma parte está em «${p.status}».`;
    if (/fail|unsuccess|attempt|not at home|return|back to sender|exception|refus|reject|lost|damag|customs? (?:hold|inspect)|pick ?up/i.test(p.eventText)) {
      return "o último evento da entrega mostra um problema.";
    }
    if (!p.event) return "a PrimeFlow não tem a data do último evento.";
    const limit = /information received/i.test(p.eventText) ? MAX_INFO_DAYS : MAX_STILL_DAYS;
    if (now.getTime() - p.event.getTime() > limit * DAY) return `o envio está sem movimento há mais de ${limit} dias.`;
  }
  const known = new Set(o.fulfillments.flatMap((f) => f.tracking));
  if (parts.some((p) => p.tracking && !known.has(p.tracking))) return "o rastreio da PrimeFlow não é o do Shopify.";
  return null;
}

/** O que o texto do n.º 13 pode dizer além do n.º 1. */
export type DelayFacts = { parts: AutoPart[]; discountGiven: boolean; now: Date };

/** O texto tem de ser o do template: só números, ligações e frases que ele prevê. `delay` só no template n.º 13. */
export function autoTextBlocker(c: SendCase, o: AutoOrder, delay?: DelayFacts): string | null {
  const lang = c.language.slice(0, 2).toUpperCase();
  const known = TEMPLATE_SENTENCES[lang];
  if (!known) return `o idioma «${c.language}» não está preparado para envio automático.`;
  const body = c.proposedReply.replace(/\r/g, "").trim();
  if (body.length > (delay ? 1000 : 700)) return "o texto é mais comprido do que o template.";

  const tracking = [...new Set(o.fulfillments.flatMap((f) => f.tracking))];
  if (tracking.some((x) => !body.includes(x))) return "o texto não tem o rastreio atual da encomenda.";
  const orderNo = orderDigits(c.orderNumber)[0] ?? "";
  if (!orderNo || !body.includes(orderNo)) return "o texto não tem o número da encomenda.";

  for (const url of body.match(/(?:https?:\/\/|www\.)[^\s)]+/gi) ?? []) {
    let u: URL;
    try {
      u = new URL(url.replace(/[.,;:]+$/, ""));
    } catch {
      return "o texto tem uma ligação que não é a do rastreio da loja.";
    }
    const host = u.hostname.replace(/^www\./, "");
    const nums = u.searchParams.get("nums");
    const store = (TRACK_HOST[c.store] ?? []).includes(host) && /^\/(?:\w{2}\/)?apps\/parcelpanel\/?$/.test(u.pathname);
    if (!store || (u.search && !(nums && tracking.includes(nums)))) return "o texto tem uma ligação que não é a do rastreio da loja.";
  }

  let rest = body.replace(/(?:https?:\/\/|www\.)[^\s)]+/gi, " ");
  for (const x of [...tracking, ...(delay?.parts.map((p) => p.localTracking).filter(Boolean) ?? [])]) rest = rest.split(x).join(" ");
  if (delay) {
    if (!promisesNews(body)) return "o texto não promete que voltamos a escrever.";
    if (/20RIVA/i.test(rest)) {
      if (delay.discountGiven) return "o código 20RIVA já foi dado a este cliente.";
      if (delay.now.getTime() - o.createdAt.getTime() <= MAX_ORDER_DAYS * DAY) return `o código 20RIVA só se dá depois de ${MAX_ORDER_DAYS} dias.`;
      rest = rest.replace(/20RIVA/gi, "codice").replace(/\b20 ?%/g, " ");
    }
  }
  const text = plain(rest);
  const off = [...text.matchAll(new RegExp(OFF_TEMPLATE.source, "g"))].find((m) => !(delay && DELAY_ALLOWED.test(m[0])));
  if (off) return `o texto sai do template («${off[0].trim()}»).`;
  if (!delay && !DELIVERY_WINDOW.test(text)) return "o texto não tem o prazo de 7 a 15 dias.";

  // Datas: no n.º 13, a do último evento da entrega; no n.º 1, só a de expedição, e só se saiu até 3 dias depois da compra (regra de 14/12/2026).
  const zone = c.store === "marlow-and-co" ? "Europe/London" : "Europe/Rome";
  const bought = zoned(o.createdAt, zone);
  const shipped = o.fulfillments.map((f) => zoned(f.createdAt, zone));
  const months = MONTHS[lang];
  let numbers = text.replace(DELIVERY_WINDOW, " ").split(orderNo).join(" ");
  const dates = new RegExp(`\\b(\\d{1,2})(?:\\.|st|nd|rd|th)? (?:of )?(${months.join("|")})\\b`, "g");
  for (const m of numbers.matchAll(dates)) {
    const day = Number(m[1]);
    const month = months.indexOf(m[2]) + 1;
    const ok = delay
      ? delay.parts.some((p) => p.day?.day === day && p.day.month === month)
      : shipped.every((s) => s.day === day && s.month === month && s.utc - bought.utc <= SHIP_DATE_DAYS * DAY);
    if (!ok) return `o texto tem uma data («${m[0]}») que não é a ${delay ? "do último evento" : "da expedição"} ou que não se pode dizer.`;
  }
  numbers = numbers.replace(dates, " ");
  const extra = /\d+/.exec(numbers);
  if (extra) return `o texto tem um número que não é do template («${extra[0]}»).`;

  // Saudação na primeira linha, assinatura nas duas últimas; no meio, só frases do template.
  const lines = rest.split("\n").map((l) => l.trim()).filter(Boolean);
  if (lines.length < 4 || lines[0].length > 60 || !lines[0].endsWith(",")) return "o texto não começa só pela saudação.";
  const sentences = plain(lines.slice(1, -2).join("\n").replace(/\n/g, ". "))
    .split(/[.!?]+ */)
    .map((s) => s.trim())
    .filter((s) => /[a-z]{3}/.test(s));
  const odd = sentences.find((s) => !known.test(s) && !(delay && DELAY_SENTENCES[lang].test(s)));
  return odd ? `o texto tem uma frase que não é do template («${odd.slice(0, 60)}»).` : null;
}

/** A caixa de email: o cliente nunca pediu para cancelar e o último email dele está por responder. */
export function autoMailBlocker(c: SendCase, ctx: AutoContext, t: Thread, mail: CustomerMail, o: AutoOrder): string | null {
  if (!t.received.length) return "o cliente não escreveu para esta caixa.";
  if (!mail.complete || !mail.emails.length) return "não foi possível ler todos os emails do cliente.";
  if (mail.emails.some((m) => asksCancel(`${m.subject}\n${m.text}`))) {
    return "um email do cliente fala de cancelamento: não se fala da expedição a quem o pediu.";
  }
  if (mail.emails.some((m) => hasRisk(`${m.subject}\n${m.text}`))) return "o cliente falou de reembolso, de contestar ou de queixa.";
  const last = latestReceived(t).date.getTime();
  const answered = t.sent.filter((s) => s.date.getTime() > last);
  const tracking = o.fulfillments.flatMap((f) => f.tracking);
  // No n.º 13 o seguimento prometido repete o rastreio: o que é novo é o estado. No n.º 1 seria repetir a resposta.
  const delay = ctx.template?.number === 13 && ctx.followUpOpen;
  if (!delay && t.sent.some((s) => tracking.some((x) => s.text.includes(x)))) return "já lhe demos este rastreio.";
  if (answered.length && !ctx.followUpOpen) return "já respondemos ao último email do cliente.";
  return mailOffTopic(mail, topicOf(ctx.template?.number ?? 0), c, t.sent);
}
