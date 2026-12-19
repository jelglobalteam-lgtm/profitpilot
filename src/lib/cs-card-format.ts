/**
 * Formatação do cartão de um caso de atendimento: só apresentação, não muda dados nem regras.
 * Parte o texto da decisão em tópicos, destaca valores e classifica as notas da cronologia.
 */

export type TextPart = { text: string; strong: boolean };

/** Valores em euros, percentagens e números de encomenda (#1234, #D1) a destacar no texto. */
const HIGHLIGHT = /(\d[\d.\s]*(?:,\d+)?\s?€|€\s?\d[\d.]*(?:,\d+)?|\d+(?:,\d+)?\s?%|#[A-Z]?\d+)/g;

export function highlightParts(text: string): TextPart[] {
  const parts: TextPart[] = [];
  let last = 0;
  for (const m of text.matchAll(HIGHLIGHT)) {
    const i = m.index ?? 0;
    if (i > last) parts.push({ text: text.slice(last, i), strong: false });
    parts.push({ text: m[0], strong: true });
    last = i + m[0].length;
  }
  if (last < text.length) parts.push({ text: text.slice(last), strong: false });
  return parts.length ? parts : [{ text, strong: false }];
}

/**
 * Parte um texto corrido em frases. Corta em ";" (menos antes de uma opção numerada, "(2)") e depois de ".", "!" ou "?" seguidos de espaço e de
 * maiúscula, número ou parêntese, para não partir datas (09/12), valores (37,40 €) nem "Sr.".
 */
export function splitSentences(text: string, semicolons = true): string[] {
  const clean = text.replace(/\s+/g, " ").trim();
  if (!clean) return [];
  const out: string[] = [];
  let start = 0;
  const re = semicolons ? /[.!?](?=\s+[A-ZÀ-ÖØ-Þ0-9(«"'])|;(?=\s+(?!\(\d))/g : /[.!?](?=\s+[A-ZÀ-ÖØ-Þ0-9(«"'])/g;
  for (const m of clean.matchAll(re)) {
    const end = (m.index ?? 0) + 1;
    const before = clean.slice(Math.max(start, end - 4), end);
    if (/\b(Sr|Sra|Dr|Dra|n\.º|ex)\.$/i.test(before)) continue;
    const s = clean.slice(start, m[0] === ";" ? end - 1 : end).trim();
    if (s) out.push(s);
    start = end;
  }
  const rest = clean.slice(start).trim();
  if (rest) out.push(rest);
  return out;
}

/** Frases que pedem uma ação ao gestor: a pergunta final ou um pedido para confirmar, decidir ou criar. */
const ASK = /\?\s*$|^(confirme|decide|decida|diga|indique|aprove|aprova|prefere|quer|deve|escolha|crie)\b|\b(é preciso|tem de|falta)\b/i;

/**
 * Texto da caixa "Preciso da sua decisão" em tópicos: o que se pede (destacado em cima) e o contexto.
 * Se nenhuma frase pedir nada, ask fica vazio e mostram-se só os tópicos.
 */
export function decisionPoints(text: string): { ask: string[]; points: string[] } {
  const sentences = splitSentences(text);
  const ask = sentences.filter((s) => ASK.test(s));
  const points = sentences.filter((s) => !ASK.test(s));
  return { ask, points };
}

export type HistoryKind = "cliente" | "nos" | "decisao" | "chefe" | "retido" | "rotina";

export const HISTORY_LABEL: Record<HistoryKind, string> = {
  cliente: "Email do cliente",
  nos: "Enviado ao cliente",
  decisao: "Decisão",
  chefe: "Revisão do Chefe",
  retido: "Envio retido",
  rotina: "Rotina",
};

/** Tipo de uma entrada da cronologia, para a etiqueta do histórico. */
export function historyKind(entry: { role?: string; summary: string }): HistoryKind {
  const t = entry.summary.trim();
  if (entry.role === "cliente") return "cliente";
  if (entry.role === "nos") return "nos";
  if (/retid[oa]|aprova[cç][aã]o anulada/i.test(t)) return "retido";
  if (/^(aprovado|rejeitado|escalado|n[aã]o responder)/i.test(t) || /\bpelo Emanuel\b/i.test(t)) return "decisao";
  if (/\bchefe\b/i.test(t)) return "chefe";
  if (/^(\d+\.[ºª]\s+)?(resposta\s+(aprovada\s+)?enviada|resposta nossa|pedido enviado)/i.test(t)) return "nos";
  if (/^(\d+\.[ºª]\s+)?(email|formul[aá]rio|cliente|novo email)/i.test(t)) return "cliente";
  return "rotina";
}

/** Primeira frase de um texto, para a linha resumida; rest diz se há mais para mostrar. */
export function headline(text: string, max = 160): { head: string; rest: boolean } {
  const sentences = splitSentences(text, false);
  let head = sentences[0] ?? "";
  // "Email 1618 (19/12 09:52): ..." — o número interno do email não ajuda a ler.
  head = head.replace(/^Email\s+\d+\s*(\([^)]*\))?:\s*/i, "");
  // "Rotina RivaSylt 19/12 10:05: Shopify ..." — o prefixo com a hora já aparece na data da entrada.
  head = head.replace(/^(Rotina|Envios aprovados)[^:]{0,40}\d{1,2}:\d{2}:\s*/i, "");
  let rest = sentences.length > 1;
  if (head.length > max) {
    head = head.slice(0, max).replace(/\s+\S*$/, "") + "…";
    rest = true;
  }
  return { head, rest };
}

/** Texto sem espaços repetidos, para comparar emails gravados em sítios diferentes. */
function norm(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

/** Um email com menos de 3 caracteres visíveis conta como vazio (há entradas gravadas só com "."). */
function realText(s: string | undefined | null): string {
  return s && norm(s).replace(/[^\p{L}\p{N}]/gu, "").length >= 3 ? s : "";
}

/**
 * Último email do cliente para o cartão: original e tradução em português.
 * A cronologia manda (a rotina nem sempre atualiza os campos lastCustomerEmail*), mas muitas entradas da
 * cronologia só trazem o original; nesse caso usa-se a tradução dos campos do caso quando o original é o mesmo
 * email. Se o email mais recente da cronologia não tem texto, valem os campos do caso. Sem tradução conhecida, pt fica vazio e o cartão mostra o original com essa indicação.
 */
export function pickLastCustomerEmail(
  timeline: { role?: string; emailOriginal: string; emailPt: string }[],
  fields: { original: string; pt: string },
): { original: string; pt: string } {
  const fOrig = realText(fields.original);
  const fPt = realText(fields.pt);
  let newest = true;
  for (let i = timeline.length - 1; i >= 0; i--) {
    const t = timeline[i];
    if (t.role !== "cliente") continue;
    const orig = realText(t.emailOriginal);
    const pt = realText(t.emailPt);
    if (!orig && !pt) {
      // O email mais recente do cliente ficou sem texto na cronologia: os campos do caso são mais recentes
      // do que qualquer email anterior da cronologia.
      if (newest && (fOrig || fPt)) break;
      newest = false;
      continue;
    }
    if (pt) return { original: orig || pt, pt };
    const same = !!fOrig && norm(fOrig).slice(0, 60) === norm(orig).slice(0, 60);
    return { original: orig, pt: same && fPt && norm(fPt) !== norm(fOrig) ? fPt : "" };
  }
  return { original: fOrig, pt: fPt && norm(fPt) !== norm(fOrig) ? fPt : "" };
}
