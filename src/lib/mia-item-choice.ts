import { asksShipTogether } from "@/lib/mia-ship-together";
import { subjects } from "@/lib/mia-asked-core";

/**
 * Encomendas em que a Mia espera que lhe digamos que artigo, cor ou tamanho enviar. A 02/01/2027 uma delas já tinha ido em quatro
 * listas diárias seguidas com a pergunta por responder, e ela respondeu «?». Só conta uma pergunta dela sobre o artigo, e só uma
 * escolha nossa a fecha: nem a lista diária, nem uma pergunta de volta, nem um «ainda não escolhemos». Funções puras.
 */

/** Até onde se procura uma pergunta por responder: muito além do que uma encomenda paga espera por sair. */
export const CHOICE_WINDOW_MS = 60 * 86_400_000;
/** À mão responde-se muitas vezes sem dizer a encomenda («The expensive one please»): só vale para uma pergunta recente. */
const LOOSE_MS = 72 * 3_600_000;
/** E só em frases curtas: uma mensagem longa sem número trata de outro assunto, mesmo que fale de cores ou de opções. */
const LOOSE_CHARS = 160;
/** A Mia separa por vezes o número (legenda da imagem) da pergunta, em mensagens seguidas. */
const BURST_MS = 2 * 60_000;

export type Talk = { at: Date; text: string; mia: boolean };
export type ItemChoices = {
  /** Por responder, com a data da primeira pergunta. */
  open: Map<string, Date>;
  /** Última escolha dada a cada encomenda sobre a qual ela perguntou. */
  answered: Map<string, Date>;
};
export const NO_CHOICES: ItemChoices = { open: new Map(), answered: new Map() };

/** Sem ligações, menções e marcas: «?variant=» não é uma pergunta sobre a variante. */
const clean = (s: string) => s.replace(/https?:\/\/\S+/g, " ").replace(/<[^>\n]*omitid[oa]>/g, " ").replace(/@~?\d{6,}/g, " ").replace(/[*_]/g, "").replace(/[’‘]/g, "'");

/** Uma linha que começa por uma encomenda, mesmo sem «#»: «1001», «1001-A-1», «2. #1001: ...». */
const HEAD = /^\W*(?:\d{1,2}\s*[.):：、]\s*)?#?\s?(\d{4,6})(?:-[A-Z]+(?:-\d+)?)?(?![\dA-Za-z]|-\d)(?!\s*[$€＄=.,]\s*\d)/;
const POINT = /^\s*\d{1,2}\s*[.):：、]\s*\S/;
const ONLY_REFS = /^(?:\W*(?:\d{1,2}\s*[.):：、]\s*)?#?\s?\d{4,6}(?:-[A-Z]+(?:-\d+)?)?(?![\dA-Za-z]))+\W*$/;

/** Título de uma secção da mensagem conjunta («*Reminder: still waiting for your answer*»): não pertence ao ponto de cima. */
const isTitle = (line: string) => /^\s*\*[^*\d]+\*\s*$/.test(line);

type Block = { orders: string[]; text: string };

/** Uma mensagem com várias encomendas: o que se diz de uma não conta para as outras. */
function blocks(raw: string): Block[] {
  const out: string[][] = [];
  for (const written of raw.split("\n")) {
    const line = clean(written);
    const last = out.at(-1);
    // Números seguidos, um por linha, são o cabeçalho da mesma frase.
    const sameHead = last?.every((l) => !l.trim() || ONLY_REFS.test(l));
    if (!last || ((isTitle(written) || HEAD.test(line) || POINT.test(line)) && !sameHead)) out.push([line]);
    else last.push(line);
  }
  return out.map((lines) => {
    const text = lines.join("\n");
    const heads = lines.map((l) => HEAD.exec(l)?.[1]);
    const named = [...text.matchAll(/\borders?\s+#?(\d{4,6})\b/gi)].map((m) => m[1]);
    return { orders: [...new Set([...subjects(text).orders, ...heads, ...named].filter((n): n is string => Boolean(n)))], text };
  });
}

const ITEM = /\b(similar|substitut\w*|alternatives?|(?:exact|identical|same) (?:match|product|item)|variants?|versions?|colou?rs?|sizes?|(?:which|two|what) (?:product|item|model|style)s?|out of stock|sold out|unavailable|(?:accept|like|want) an? replacement)\b/i;
/** Com isto na mensagem, a pergunta pode vir noutra frase («Would this be acceptable?»). */
const MISSING = /\b(similar|substitut\w*|alternatives?|(?:exact|identical) (?:match|product|item)|out of stock|sold out|unavailable|no longer (?:available|produce\w*))\b/i;
const ASKS = /\?|\bplease (?:confirm|select|choose|advise|inquire)\b|\bconfirm (?:which|what|whether|if)\b|\blet (?:me|us) know\b|\bif (?:this|it|that) is (?:acceptable|ok|fine)\b|\b(?:haven't|have not|not) (?:yet )?(?:confirmed|chosen|selected)\b/i;
/** Perguntas sobre a entrega, a morada, as taxas ou o que o cliente já recebeu: não esperam uma escolha do artigo. */
const ELSEWHERE = /\b(?:address|redeliver\w*|deliver(?:y|ed)|received|fee|refund|phone|customs|tracking|confirm (?:the )?payment|send (?:me|us) [^.\n]*photos?|(?:have|any) questions?)\b/i;
/** Pergunta do artigo mesmo que fale também da entrega ou do reembolso. */
const PLAIN = /\bconfirm (?:the |which |what )?(?:colou?r|size|variant|version|model)\b|\banother one\b/i;
const COLOUR = /\b(?:black|white|brown|beige|gr[ae]y|blue|navy|green|red|pink|camel|khaki|cream|nero|bianc[oa]|marrone|grigi[oa]|blu|verde|ross[oa]|rosa|\d?X{1,3}L|XS)\b/i;
/** Ela já tem a resposta e diz o que vai fazer. */
const TAKEN = /\b(?:will|'ll) (?:ship|send|use|arrange)\b[^.\n]*\b(?:similar|substitut\w*|instead|alternative)\b/i;

const sentences = (text: string) => text.replace(/？/g, "?").split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
const asksItem = (text: string) =>
  sentences(text).some((s) => ASKS.test(s) && (PLAIN.test(s) || !ELSEWHERE.test(s)) && (PLAIN.test(s) || ITEM.test(s) || MISSING.test(text) || (ITEM.test(text) && /\baccept/i.test(s)) || (COLOUR.test(text) && /\b(?:accept\w*|want|like|prefer|ok|okay|instead)\b/i.test(s))));

/** Ainda não há escolha, mesmo que se fale do artigo. */
const UNDECIDED =
  /\b(?:not|haven't|hasn't) (?:yet )?(?:been )?(?:chosen|decided|confirmed|selected|sure|acceptable)\b|\bwaiting (?:for|on)\b|\bstill (?:waiting|deciding|checking)\b|\b(?:until|once|after) (?:we|the (?:customer|client))\b|\bnot? [^.\n]{0,40}\byet\b|\blet you know\b|\blet (?:me|us) (?:check|ask|see)\b|\bwill (?:confirm|check|decide|ask|answer|reply|choose)\b|\bask(?:ing|ed)? (?:the |our )?(?:customer|client)\b|\b(?:customer|client) asking\b|\btoo different\b|\b(?:need|like|wants?) to (?:know|see|think|check|ask)\b/i;
/** Frases que não escolhem: condições, perguntas (também sem «?»), pedidos de fotografias ou preço, a entrega e os cancelamentos. */
const ASIDE =
  /\?$|^\W*(?:if|what|which|how|when|can|could|do|does|did|is|are|has|have|would)\b|\b(?:photos?|pictures?|images?|videos?|price|quot\w*|size chart|materials?|measurements?|address|phone|deliver\w*|track\w*|via|viale)\b|\bcancel/i;
const NEGATED = /\b(?:do not|don't|cannot|can't|won't|not|no)\b/i;
const THING = /\b(?:similar|substitut\w*|alternative|variant|version|option|number \d|colou?r|size|one)\b/i;
/** «L please», «M». */
const SIZE = /^(?:size )?(?:XS|S|M|L|\d?X{1,3}L)(?: please)?\W*$/i;
const WANTS = /\b(?:send|ship|use|take|need|please|want\w*|like|prefer\w*|choose|chose|select|accept\w*|approve\w*|agree\w*|go with|change|fine|ok|okay|good|perfect)\b/i;
const DECIDES = /\b(?:we|i) (?:can |will |do |would |'ll )?(?:accept|approve|agree|choose|chose|prefer|select|take)\b/i;
const ASSENT = /^\W*(?:yes|ok|okay|perfect|agreed|approved|accepted|go ahead|(?:we|i) (?:accept|approve|agree))\b/i;
const THANKS = /^\W*(?:ok(?:ay)?|yes)?[\s,.!]*(?:thank\w*(?: you)?[^.]*)?\W*$/i;

/** Sem o número da encomenda à frente, para se ver como começa a frase. */
const body = (s: string) => s.replace(HEAD, "").replace(/^\s*[:：,–-]\s*/, "").replace(/\(Riva\w* \w+\)/i, "").trim();
const choosing = (s: string) => !ASSENT.test(s) && (DECIDES.test(s) || SIZE.test(s) || (COLOUR.test(s) && /\bin\b/i.test(s)) || ((THING.test(s) || COLOUR.test(s)) && (WANTS.test(s) || s.split(/\s+/).length <= 4)));

/** O que nós escrevemos escolhe o artigo? */
function picks(text: string): "escolha" | "sim" | null {
  if (UNDECIDED.test(text) || /\b(?:today's|daily|the) list\b/i.test(text)) return null;
  const said = sentences(text)
    .map(body)
    .filter((s) => s && !ASIDE.test(s) && !asksShipTogether(`1 ${s}`, "1"))
    // «Don't send the khaki, send the black one»: só a parte negada é que não conta.
    .flatMap((s) => s.split(/[,;]\s*|\bbut\b/))
    .map((s) => s.trim())
    .filter((s) => s && !NEGATED.test(s));
  if (said.some(choosing)) return "escolha";
  return said.some((s) => ASSENT.test(s)) ? "sim" : null;
}

/** Percorre a conversa pela ordem em que foi escrita e diz o que ficou por escolher. */
export function itemChoices(talk: Talk[]): ItemChoices {
  const open = new Map<string, Date>();
  const answered = new Map<string, Date>();
  const asked = new Map<string, number>();
  /** De que encomendas ela falou por último: um «yes» solto responde a isso. */
  let topic: string[] = [];
  const rows = [...talk].sort((a, b) => a.at.getTime() - b.at.getTime()).map((t) => ({ ...t, ms: t.at.getTime(), blocks: blocks(t.text) }));
  const recent = (ms: number) => {
    const found = [...open.keys()].filter((n) => ms - asked.get(n)! <= LOOSE_MS);
    return found.length === 1 ? found : [];
  };
  const near = (ms: number) => {
    const found = new Set(rows.filter((r) => r.mia && Math.abs(r.ms - ms) <= BURST_MS).flatMap((r) => r.blocks.flatMap((b) => b.orders)));
    return found.size === 1 ? [...found] : [];
  };
  const close = (n: string, at: Date) => {
    open.delete(n);
    answered.set(n, at);
  };

  for (const r of rows) {
    const named = r.blocks.flatMap((b) => b.orders);
    for (const b of r.blocks) {
      if (r.mia) {
        if (asksItem(b.text)) {
          const about = b.orders.length ? b.orders : near(r.ms).length ? near(r.ms) : recent(r.ms);
          for (const n of about) {
            if (!open.has(n)) open.set(n, r.at);
            asked.set(n, r.ms);
          }
          if (about.length) topic = about;
        } else if (TAKEN.test(b.text)) for (const n of b.orders.length ? b.orders : recent(r.ms)) if (asked.has(n)) close(n, r.at);
        continue;
      }
      const pick = picks(b.text);
      if (!pick) continue;
      if (b.orders.length) for (const n of b.orders) if (asked.has(n)) close(n, r.at);
      // Sem número, só uma mensagem inteira sem encomendas, e um «yes» só quando foi disso que ela falou por último.
      if (named.length || clean(r.text).trim().length > LOOSE_CHARS) continue;
      for (const n of recent(r.ms)) if (pick === "escolha" || (topic.includes(n) && !THANKS.test(b.text))) close(n, r.at);
    }
    if (r.mia && named.length && !r.blocks.some((b) => asksItem(b.text))) topic = named;
  }
  return { open, answered };
}

const day = new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "numeric", month: "numeric" });
export const waitingWhy = (number: string, since: Date) => `#${number}: a Mia perguntou a ${day.format(since)} que artigo, cor ou tamanho deve enviar e ainda não lhe demos a escolha.`;
export const WAITING_HOW = "Para voltarem à lista, a escolha tem de ser dada à Mia no grupo dela, com o número da encomenda.";
