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

/** Margem entre a hora gravada em lastCustomerEmailAt e a hora da entrada da cronologia que regista esse email. */
const FIELDS_SLACK_MS = 5 * 60 * 1000;

/**
 * Entrada da cronologia (das que registam emails do cliente, por ordem) a que pertencem os campos lastCustomerEmail*:
 * a primeira registada na hora do email ou depois. A rotina nem sempre atualiza esses campos quando chega um email
 * novo (#1403, 20/12/2026): sem esta conta, o email antigo aparecia no lugar do novo, com a data do novo.
 * -1 quando a hora dos campos não é conhecida ou nenhuma entrada é posterior.
 */
function fieldsSlot(entries: { at: string | null }[], fieldsAt: string | null | undefined): number {
  const t0 = fieldsAt ? Date.parse(fieldsAt) : NaN;
  if (Number.isNaN(t0)) return -1;
  return entries.findIndex((e) => e.at !== null && Date.parse(e.at) >= t0 - FIELDS_SLACK_MS);
}

export type LastCustomerEmail = {
  original: string;
  pt: string;
  /**
   * Resumo do email mais recente do cliente quando a rotina não guardou o texto dele e os campos do caso são de um
   * email anterior ("" nos outros casos). original e pt continuam a ser os dos campos (o email anterior).
   */
  newerSummary: string;
};

/**
 * Último email do cliente para o cartão: original e tradução em português.
 * A cronologia manda (a rotina nem sempre atualiza os campos lastCustomerEmail*), mas muitas entradas da
 * cronologia só trazem o original; nesse caso usa-se a tradução dos campos do caso quando o original é o mesmo
 * email. Se o email mais recente da cronologia não tem texto, valem os campos do caso, a não ser que a hora deles
 * (fieldsAt) mostre que são de um email anterior: aí vem também o resumo desse email mais recente (newerSummary). Sem tradução conhecida, pt fica
 * vazio e o cartão mostra o original com essa indicação.
 */
export function pickLastCustomerEmail(
  timeline: { n?: number; at?: string | null; role?: string; summary?: string; emailOriginal: string; emailPt: string }[],
  fields: { original: string; pt: string; at?: string | null },
): LastCustomerEmail {
  const fOrig = realText(fields.original);
  const fPt = realText(fields.pt);
  const clients = timeline.filter((t) => t.role === "cliente");
  const slot = fieldsSlot(
    clients.map((t) => ({ at: t.at ?? null })),
    fields.at,
  );
  let newest = true;
  for (let i = clients.length - 1; i >= 0; i--) {
    const t = clients[i];
    const orig = realText(t.emailOriginal);
    const pt = realText(t.emailPt);
    if (!orig && !pt) {
      if (newest && slot !== -1 && slot < i && (t.summary ?? "").trim()) {
        // Os campos do caso são de um email anterior a este: o cartão mostra o resumo, nunca o email antigo.
        return { original: fOrig, pt: fPt && norm(fPt) !== norm(fOrig) ? fPt : "", newerSummary: (t.summary ?? "").trim() };
      }
      // O email mais recente do cliente ficou sem texto na cronologia: os campos do caso são mais recentes
      // do que qualquer email anterior da cronologia.
      if (newest && (fOrig || fPt)) break;
      newest = false;
      continue;
    }
    if (pt) return { original: orig || pt, pt, newerSummary: "" };
    const same = !!fOrig && norm(fOrig).slice(0, 60) === norm(orig).slice(0, 60);
    return { original: orig, pt: same && fPt && norm(fPt) !== norm(fOrig) ? fPt : "", newerSummary: "" };
  }
  return { original: fOrig, pt: fPt && norm(fPt) !== norm(fOrig) ? fPt : "", newerSummary: "" };
}

export type ThreadEmail = {
  role: "cliente" | "nos";
  at: string | null;
  pt: string;
  original: string;
  /** Texto vindo dos campos do caso (a cronologia só tinha o resumo). */
  fromCase: boolean;
  /** Só existe o resumo da rotina: o texto do email não foi guardado. pt traz o resumo. */
  summaryOnly: boolean;
};

/** Notas da cronologia sem papel que registam um email do cliente ("Cliente (04/12 …)", "1.º email …", "Formulário …"). */
const CLIENT_NOTE = /^(\d+\.[ºª]\s+)?(e-?mails?|formul[aá]rio|novo email|cliente)\b/i;

function isClientEntry(t: { role?: string; summary?: string }): boolean {
  if (t.role === "cliente") return true;
  return !t.role && CLIENT_NOTE.test((t.summary ?? "").trim());
}

/**
 * Emails para o separador "Emails", por ordem. Entram os emails com texto e também os emails do cliente que a rotina
 * só registou como resumo (com o resumo, assinalados), para a conversa não ficar só com o nosso lado. O último email
 * do cliente guardado nos campos do caso preenche a entrada do cliente sem texto registada na hora desse email
 * (fieldsAt; sem ela, a última); se não houver nenhuma, entra na sua data.
 */
export function threadEmails(
  timeline: { n: number; at: string | null; role?: string; summary?: string; emailOriginal: string; emailPt: string }[],
  last: { original: string; pt: string; at: string | null; fieldsAt?: string | null },
): ThreadEmail[] {
  const list: ThreadEmail[] = [];
  for (const t of [...timeline].sort((a, b) => (a.n || 999) - (b.n || 999))) {
    const orig = realText(t.emailOriginal);
    const pt = realText(t.emailPt);
    if ((t.role === "cliente" || t.role === "nos") && (orig || pt)) {
      list.push({ role: t.role, at: t.at, pt, original: orig || pt, fromCase: false, summaryOnly: false });
    } else if (isClientEntry(t) && (t.summary ?? "").trim()) {
      list.push({ role: "cliente", at: t.at, pt: (t.summary ?? "").trim(), original: "", fromCase: false, summaryOnly: true });
    }
  }
  const text = realText(last.original) || realText(last.pt);
  if (!text) return list;
  const key = (s: string) => norm(s).slice(0, 60);
  const known = list.some(
    (e) => e.role === "cliente" && !e.summaryOnly && [e.original, e.pt].some((s) => s && (key(s) === key(last.original) || key(s) === key(last.pt))),
  );
  if (known) return list;
  const filled = { pt: realText(last.pt), original: realText(last.original) || realText(last.pt) };
  // Com a hora dos campos conhecida, o texto vai para o email do cliente registado nessa hora (não para o último,
  // que pode ser um email mais recente que a rotina só resumiu); sem ela, para o último email do cliente.
  const clients = list.filter((e) => e.role === "cliente");
  const slot = fieldsSlot(clients, last.fieldsAt);
  const target = last.fieldsAt ? (slot === -1 ? undefined : clients[slot]) : clients[clients.length - 1];
  if (target?.summaryOnly) {
    Object.assign(target, filled, { fromCase: true, summaryOnly: false });
    return list;
  }
  const at = last.fieldsAt ?? last.at;
  const extra: ThreadEmail = { role: "cliente", at, ...filled, fromCase: true, summaryOnly: false };
  const t0 = at ? Date.parse(at) : NaN;
  const idx = Number.isNaN(t0) ? -1 : list.findIndex((e) => e.at !== null && Date.parse(e.at) > t0);
  if (idx === -1) list.push(extra);
  else list.splice(idx, 0, extra);
  return list;
}
