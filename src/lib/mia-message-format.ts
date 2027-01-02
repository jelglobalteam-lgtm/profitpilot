/**
 * Formato e limpeza das mensagens à Mia (Chefe, 21/12/2026 00:48):
 * um ponto por encomenda, a encomenda em destaque, o pedido numa linha e os dados de entrega por baixo;
 * notas internas (das rotinas, sobre o que leram ou não leram) nunca seguem para a Mia.
 */

/** Frases que são notas internas das rotinas, em inglês ou português (com ou sem acentos). */
const INTERNAL = [
  /n[ãa]o\s+lid[ao]s?\s+nesta\s+execu[çc][ãa]o/i,
  /nesta\s+execu[çc][ãa]o/i,
  /\b(?:in|during)\s+this\s+run\b/i,
  /\bnot\s+read\s+(?:in|during)\b/i,
  /sem\s+conversa\s+de\s+cota[çc][ãa]o/i,
  /\bno\s+quote\s+conversation\b/i,
  /\bn[ãa]o\s+cotad[oa]\b/i,
  /\bnot\s+quoted\b/i,
  /\b(?:a\s+)?rotina\b/i,
  /\broutine\b/i,
  /\bcs_[a-z_]+/i,
  /\bParcel\s*Panel\b/i,
  /\bChefe\b/,
];

/** Código postal com país. */
const POSTAL =
  /\b\d{4,5}\b[^.]*\b(?:ital(?:y|ia)|itália|germany|alemanha|deutschland|france|fran[çc]a|spain|espanha|españa|netherlands|nederland|países\s+baixos|belgium|bélgica|austria|áustria|portugal)\b/i;
const ADDRESS_LABEL = /^(?:address|morada)\b/i;

/** Outros dados de entrega: horário, nome na campainha, telefone, onde deixar. */
const DELIVERY = [
  /^(?:name\s+on|nome\s+na)\b/i,
  /^(?:hours|opening\s+hours|horário)\b/i,
  /^(?:phone|telephone|telefone|tel\.)\b/i,
  /\b(?:leave\s+the\s+(?:parcel|package)|deixar\s+o\s+pacote)\b/i,
];

const GREETING =
  /^\s*(?:(?:hi|hello|hey|dear|ol[áa]|good\s+(?:morning|afternoon|evening)|bom\s+dia|boa\s+(?:tarde|noite))(?:\s+again|\s+de\s+novo)?(?:,?\s+@?mia\b\s*[,.!:]*|\s*[,!]))\s*/i;

/** As mensagens à Mia começam logo pelo assunto, sem "Hi Mia" nem "Olá Mia" (Emanuel, 22/12/2026). */
export function withoutGreeting(text: string): string {
  const rest = text.replace(GREETING, "");
  return rest === text || /^https?:/i.test(rest) ? rest : rest.charAt(0).toUpperCase() + rest.slice(1);
}

/** Pode partir a mais numa abreviatura desconhecida: serve para procurar e voltar a juntar pela mesma ordem, não para mudar frases de sítio. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])(?<!(?<![\p{L}/-])(?:[Ff]raz|[Ll]oc|[Ss]ig|[Ss]ra?|[Mm]rs?|[Mm]s|[Dd]r|[Nn])\.)\s+(?=[A-ZÀ-ÚÇ0-9#(«"])/u)
    .map((s) => s.trim())
    .filter(Boolean);
}

/** Frases com notas internas (para validar antes de pôr na fila). */
export function internalNotes(text: string): string[] {
  return splitSentences(text).filter((s) => INTERNAL.some((r) => r.test(s)));
}

/** Tira as frases de notas internas. */
export function stripInternal(text: string): string {
  return splitSentences(text)
    .filter((s) => !INTERNAL.some((r) => r.test(s)))
    .join(" ");
}

/** Abreviaturas de moradas e de tratamento: o ponto delas não acaba a frase. */
const ABBREVIATION =
  /(?<!\p{L})(?:\p{L}|fraz|loc|\p{L}*str(?:ad)?|prov|naz|com|reg|circ|p\.?zza|p\.?za|p\.?le|v\.?le|c\.?so|c\.?da|l\.?go|vic|int|sc|scala|pal|ed|edif|ang|km|civ|nr|no|num|apt|dep|st|sta|sto|ste|ss|rd|ave|av|bldg|fl|hr|hrs|c\.a|c\.o|att|sigg?|sig\.?ra|sra?|mr|mrs|ms|dr|dott|dott\.?ssa|ing|avv|geom|prof|arch|f\.?lli|eng|tel|cell?|cap|lt|esc|esq|dto|urb|lote|bl)\.$/iu;
const COMPANY = /(?<!\p{L})(?:s\.? ?r\.? ?l|s\.? ?p\.? ?a|s\.? ?n\.? ?c|s\.? ?a\.? ?s|lda|ltd|inc|gmbh)\.$/iu;
/** Rua à vista perto do fim da frase, ainda sem código postal nem país depois dela. */
const STREET =
  /(?<!\p{L})(?:(?:address|morada|indirizzo)(?=:)|via|viale|v\.le|piazz\p{L}*|p\.zza|corso|c\.so|largo|vicolo|strad\p{L}*|contrada|c\.da|localit\p{L}|borgo|street|road|avenue|lane|rua|avenida|travessa|rue|\p{L}*stra(?:ß|ss)e|\p{L}*straat|platz)(?!\p{L})/iu;
const COMPLETE = /(?:\([A-Z]{2}\)|(?<!\p{L})(?:ital(?:y|ia)|itália|germany|alemanha|deutschland|france|fran[çc]a|spain|espanha|españa|netherlands|nederland|países baixos|belgium|bélgica|austria|áustria|portugal|uk|united kingdom|reino unido))[.)]*$|(?<![#\d])\b\d{4,5}\b,? [^.\d]*\p{L}{4,}\.$/iu;

/**
 * As frases, com a morada sempre inteira. Um ponto pode ser de uma abreviatura («Viale N. Exemplo»): sempre que a frase acaba
 * numa, ou a meio de uma morada, junta-se à seguinte, tal como foi escrita. Juntar a mais só muda a apresentação.
 */
function wholeSentences(text: string): string[] {
  const out = splitSentences(text);
  // Do fim para o princípio: o que se junta passa a ser morada para a frase anterior. Depois de juntar, volta-se a ver a mesma.
  for (let i = out.length - 2; i >= 0; i--) {
    while (i + 1 < out.length && openEnd(out[i], out[i + 1])) out.splice(i, 2, `${out[i]} ${out[i + 1]}`);
  }
  return out;
}

function openEnd(s: string, next: string): boolean {
  if (!s.endsWith(".")) return false;
  const street = [...s.matchAll(new RegExp(STREET, "giu"))].at(-1);
  if (street && !COMPLETE.test(s) && s.slice(street.index).split(" ").length <= 10) return true;
  if (COMPANY.test(s)) return false;
  // A seguinte é o resto de uma morada, sem rótulo: uma palavra curta ou com maiúscula antes dela pode ser abreviatura.
  if (POSTAL.test(next) && !ADDRESS_LABEL.test(next) && !COMPLETE.test(s)) return /(?<![\p{L}\d])(?:\p{Lu}\p{L}*|\p{L}{1,4})\.$/u.test(s);
  // «Blu / M.» é um tamanho, não uma abreviatura.
  return ABBREVIATION.test(s) && !/\/ ?\p{L}\.$/u.test(s);
}

/** Uma frase corrida que fala da morada fica onde foi escrita. */
const PROSE = /^(?:it|this|that|the|our|we|they|he|she|you|please|if|é|fica|o|a|os|as|esta|este|está|por favor|se)\s| (?:to|is|at|was|again|para|é|está|fica|na|no) /i;

/** Pode ir para os dados de entrega? Uma pergunta, ou uma morada que não se vê acabar, fica no texto. */
function isDelivery(s: string): boolean {
  if (s.includes("?")) return false;
  if (ADDRESS_LABEL.test(s)) return COMPLETE.test(s);
  return (POSTAL.test(s) && COMPLETE.test(s) && !PROSE.test(s) && !/#\d|: /.test(s)) || DELIVERY.some((r) => r.test(s));
}

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Um pedido arrumado: "*#1001* (Loja)", ou "*#1001-A* (Loja)" quando é só uma parte, e o resto da 1.ª frase (rastreio) por baixo, o pedido num parágrafo
 * e os dados de entrega, uma linha cada, debaixo de "Dados de entrega:" / "Delivery details:". Na dúvida, o texto fica como foi escrito.
 */
export function formatMiaItem(text: string, lang: "en" | "pt"): string {
  // Escrito em várias linhas (uma morada linha a linha, por exemplo): ficam como estão. Uma linha numerada junta-se à anterior, para não se confundir com os pontos da mensagem.
  const [head = "", ...below] = text.replace(/\n\s*(?=\d{1,2}[.)]\s)/g, " ").split("\n").map(stripInternal).filter(Boolean);
  const sentences = wholeSentences(head);
  if (!sentences.length) return "";
  const lines: string[] = [];
  const first = sentences[0].match(/^(?:order|encomenda)\s+(#\d+(?:-[A-Z\d]+)*(?:\s+(?:and|e)\s+\d+-[A-Z]+)*)\s*(\([^)]*\))?\s*[,:]?\s*(.*)$/i);
  let rest = sentences;
  if (first) {
    lines.push(`*${first[1]}*${first[2] ? ` ${first[2]}` : ""}`);
    const info = first[3].trim();
    if (info && info !== ".") lines.push(cap(info));
    rest = sentences.slice(1);
  }
  const delivery = below.length ? [] : rest.filter(isDelivery);
  const ask = rest.filter((s) => !delivery.includes(s));
  if (ask.length) lines.push(ask.join(" "));
  if (delivery.length) lines.push(`${lang === "en" ? "Delivery details:" : "Dados de entrega:"}\n${delivery.join("\n")}`);
  return [...lines, ...below].join("\n");
}
