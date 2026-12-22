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

/** Dados de entrega: morada, código postal com país, horário, nome na campainha, telefone, onde deixar. */
const DELIVERY = [
  /^(?:address|morada)\b/i,
  /\b\d{4,5}\b[^.]*\b(?:ital(?:y|ia)|itália|germany|alemanha|deutschland|france|fran[çc]a|spain|espanha|españa|netherlands|nederland|países\s+baixos|belgium|bélgica|austria|áustria|portugal)\b/i,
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

export function splitSentences(text: string): string[] {
  return text
    .replace(/\s+/g, " ")
    .trim()
    .split(/(?<=[.!?])\s+(?=[A-ZÀ-ÚÇ0-9#(«"])/)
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

const cap = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

/**
 * Um pedido arrumado: "*#1208* (Loja)" e o resto da 1.ª frase (rastreio) por baixo, o pedido num parágrafo
 * e os dados de entrega, uma linha cada, debaixo de "Dados de entrega:" / "Delivery details:".
 */
export function formatMiaItem(text: string, lang: "en" | "pt"): string {
  const sentences = splitSentences(stripInternal(text));
  if (!sentences.length) return "";
  const lines: string[] = [];
  const first = sentences[0].match(/^(?:order|encomenda)\s+(#\d+)\s*(\([^)]*\))?\s*,?\s*(.*)$/i);
  let rest = sentences;
  if (first) {
    lines.push(`*${first[1]}*${first[2] ? ` ${first[2]}` : ""}`);
    const info = first[3].trim();
    if (info && info !== ".") lines.push(cap(info));
    rest = sentences.slice(1);
  }
  const delivery = rest.filter((s) => DELIVERY.some((r) => r.test(s)));
  const ask = rest.filter((s) => !delivery.includes(s));
  if (ask.length) lines.push(ask.join(" "));
  if (delivery.length) lines.push(`${lang === "en" ? "Delivery details:" : "Dados de entrega:"}\n${delivery.join("\n")}`);
  return lines.join("\n");
}

/** Vários pedidos: um ponto por pedido, separados por uma linha em branco. Um só pedido: sem ponto. */
export function formatMiaList(items: string[], lang: "en" | "pt"): string {
  const done = items.map((t) => formatMiaItem(t, lang)).filter(Boolean);
  if (done.length === 1) return done[0];
  return done.map((t) => `• ${t}`).join("\n\n");
}
