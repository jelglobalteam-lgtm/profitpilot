import type { CsCaseView } from "@/lib/cs-types";
import { isPending } from "@/lib/cs-case-groups";

/**
 * Procura do ecrã Casos (pedido do Emanuel de 23/12/2026): por número de encomenda, cliente, rastreio, artigo ou texto dos emails.
 * Procura nos casos já carregados, sem idas à base de dados. O ecrã limita os resultados ao filtro escolhido, e só alarga
 * a todos os casos quando o Emanuel o pede (23/12/2026: "se eu procurar 1001 no pendentes de si só quero encontrar o 1001").
 */

type SearchCase = Pick<
  CsCaseView,
  | "id"
  | "status"
  | "decision"
  | "issueType"
  | "threat"
  | "orderNumber"
  | "customerName"
  | "customerEmail"
  | "items"
  | "trackingStatus"
  | "lastCustomerEmailPt"
  | "lastCustomerEmailOriginal"
  | "proposedReply"
  | "proposedReplyPt"
  | "complaintReason"
  | "requests"
  | "offered"
  | "decisionQuestion"
  | "managerNote"
  | "timeline"
>;

/** 0 = encomenda, 1 = cliente, artigo ou envio, 2 = texto dos emails e notas. */
type Field = { rank: 0 | 1 | 2; label: string; text: string; folded: string };

export type CaseSearchEntry<C extends SearchCase = SearchCase> = { c: C; fields: Field[] };

export type CaseSearchHit<C extends SearchCase = SearchCase> = {
  c: C;
  /** Onde se encontrou, quando não se vê logo na linha da lista (null para encomenda, nome e email). */
  found: { label: string; before: string; match: string; after: string } | null;
};

/** Minúsculas e sem acentos, com o mesmo comprimento do texto: as posições servem para cortar o excerto. */
function fold(nfc: string): string {
  return nfc.replace(/[^\x00-\x7f]/g, (ch) => ch.normalize("NFD")[0].toLowerCase()[0]).toLowerCase();
}

/** Texto de um campo, seja qual for a forma em que ficou gravado. */
export function plainText(raw: unknown): string {
  if (typeof raw === "string") return raw;
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "object") return Object.values(raw).map(plainText).filter(Boolean).join(" ");
  return String(raw);
}

const CASE_TEXTS = [
  "customerName", "customerEmail", "orderNumber", "items", "complaintReason", "trackingStatus",
  "offered", "requests", "templateLabel", "managerNote", "decisionQuestion",
] as const;

/** Os textos do cartão de um caso, sempre como texto: uma lista vazia gravada por uma rotina rebentava o ecrã ao abrir o caso. */
export function caseTexts(d: Partial<Record<(typeof CASE_TEXTS)[number], unknown>>): Record<(typeof CASE_TEXTS)[number], string> {
  return Object.fromEntries(CASE_TEXTS.map((k) => [k, plainText(d[k])])) as Record<(typeof CASE_TEXTS)[number], string>;
}

/** Palavras a procurar; "#1002" e "1002" são o mesmo. */
export function searchWords(query: string): string[] {
  return fold(query.normalize("NFC"))
    .split(/\s+/)
    .map((w) => w.replace(/^#+/, ""))
    .filter(Boolean);
}

/** A palavra é um número de encomenda? Sozinho, qualquer número curto; com outras palavras (mocassins 42), só com 4 ou 5 algarismos. */
function isOrderWord(word: string, alone: boolean): boolean {
  return alone ? /^\d{1,5}$/.test(word) : /^\d{4,5}$/.test(word);
}

export function buildCaseSearch<C extends SearchCase>(cases: C[]): CaseSearchEntry<C>[] {
  return cases.map((c) => {
    const fields: Field[] = [];
    // As rotinas gravam às vezes uma lista ou um objeto onde se espera texto: procura-se na mesma, sem rebentar o ecrã.
    const add = (rank: Field["rank"], label: string, raw: unknown) => {
      const text = plainText(raw).normalize("NFC");
      if (!text.trim()) return;
      fields.push({ rank, label, text, folded: fold(text) });
    };
    add(0, "Encomenda", c.orderNumber);
    add(1, "Cliente", c.customerName);
    add(1, "Cliente", c.customerEmail);
    add(1, "Artigo", c.items);
    add(1, "Envio", c.trackingStatus);
    add(2, "Email do cliente", c.lastCustomerEmailPt);
    add(2, "Email do cliente", c.lastCustomerEmailOriginal);
    add(2, "Resposta proposta", c.proposedReplyPt);
    add(2, "Resposta proposta", c.proposedReply);
    for (const t of c.timeline) {
      const label = t.role === "cliente" ? "Email do cliente" : t.role === "nos" ? "Email nosso" : "Histórico";
      add(2, label, t.emailPt);
      add(2, label, t.emailOriginal);
      add(2, "Histórico", t.summary);
    }
    add(2, "Motivo", c.complaintReason);
    add(2, "Pedido do cliente", c.requests);
    add(2, "Já oferecido", c.offered);
    add(2, "Pergunta para si", c.decisionQuestion);
    add(2, "Nota", c.managerNote);
    return { c, fields };
  });
}

/** Posição da palavra no campo, ou -1. */
function indexIn(f: Field, word: string): number {
  // Número curto fora da encomenda (1001, 39): só como número inteiro, senão aparecia dentro de rastreios, telefones e datas.
  if (f.rank !== 0 && /^\d{1,4}$/.test(word)) {
    const m = new RegExp(`(?<!\\d)${word}(?!\\d)`).exec(f.folded);
    return m ? m.index : -1;
  }
  return f.folded.indexOf(word);
}

function excerpt(f: Field, at: number, length: number): NonNullable<CaseSearchHit["found"]> {
  const clean = (s: string) => s.replace(/\s+/g, " ");
  const from = Math.max(0, at - 30);
  const to = Math.min(f.text.length, at + length + 70);
  return {
    label: f.label,
    before: (from > 0 ? "…" : "") + clean(f.text.slice(from, at)),
    match: clean(f.text.slice(at, at + length)),
    after: clean(f.text.slice(at + length, to)) + (to < f.text.length ? "…" : ""),
  };
}

/**
 * Casos com todas as palavras escritas. Primeiro a encomenda exata, depois encomenda, cliente, artigo ou envio, e por fim o texto dos emails;
 * em cada grupo, os que esperam o Emanuel vêm à frente. Dentro disso mantém-se a ordem da lista.
 * Com `ownOrder`, um número de encomenda só encontra os casos dessa encomenda, sem os que apenas a mencionam.
 */
export function searchCases<C extends SearchCase>(index: CaseSearchEntry<C>[], query: string, { ownOrder = false } = {}): CaseSearchHit<C>[] {
  const words = searchWords(query);
  if (words.length === 0) return [];
  const numbersOnly = words.every((w) => /^\d+$/.test(w));
  const hits: { hit: CaseSearchHit<C>; score: number }[] = [];
  for (const { c, fields } of index) {
    // Cada palavra conta no melhor campo onde aparece; a linha explica a palavra encontrada mais fundo.
    let worst: { f: Field; at: number; word: string } | null = null;
    let all = true;
    for (const word of words) {
      let best: { f: Field; at: number; word: string } | null = null;
      const asOrder = ownOrder && isOrderWord(word, numbersOnly);
      for (const f of fields) {
        if (asOrder && f.rank !== 0) continue;
        if (best && f.rank >= best.f.rank) continue;
        // Pelo início do número: 100 encontra a 1001 enquanto se escreve, mas 1001 não encontra a 11001.
        const at = asOrder ? f.folded.search(new RegExp(`(?<!\\d)${word}`)) : indexIn(f, word);
        if (at >= 0) best = { f, at, word };
      }
      if (!best) {
        all = false;
        break;
      }
      if (!worst || best.f.rank > worst.f.rank) worst = best;
    }
    if (!all || !worst) continue;
    const exact = words.length === 1 && worst.f.rank === 0 && worst.f.folded.split(/[^\p{L}\d]+/u).includes(words[0]);
    const visible = worst.f.label === "Encomenda" || worst.f.label === "Cliente";
    hits.push({
      hit: { c, found: visible ? null : excerpt(worst.f, worst.at, worst.word.length) },
      score: (exact ? 0 : worst.f.rank === 2 ? 4 : 2) + (isPending(c) ? 0 : 1),
    });
  }
  return hits.sort((a, b) => a.score - b.score).map((h) => h.hit);
}
