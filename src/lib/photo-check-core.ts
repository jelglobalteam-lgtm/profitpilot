import { isPending } from "@/lib/cs-case-groups";
import type { CsCaseView } from "@/lib/cs-types";

/**
 * Comparar as fotografias do cliente com as do nosso site antes de aprovar o email (pedido do Emanuel, 27/12/2026).
 * Funções puras, usadas no ecrã e no servidor.
 */

/** Fotografias que cabem na imagem única que a PrimeFlow aceita por disputa (dispute-photo.ts). */
export const MAX_DISPUTE_PHOTOS = 6;

/** "duvida": as fotografias não chegam para dizer. */
export const PHOTO_VERDICTS = ["igual", "diferente", "duvida"] as const;
export type PhotoVerdict = (typeof PHOTO_VERDICTS)[number];
export const VERDICT_LABEL: Record<PhotoVerdict, string> = {
  igual: "é o mesmo artigo",
  diferente: "não é o mesmo artigo",
  duvida: "não dá para dizer pelas fotografias",
};

export type PhotoCheck = { at: string; photoCount: number; items: { key: string; title: string; verdict: PhotoVerdict }[] };

export type ComparePart = { number: string; item: string; quote: number; blocked: string };
export type CompareItem = {
  key: string;
  order: string;
  title: string;
  variant: string;
  quantity: number;
  /** Página do produto, já na variante comprada ("" se não está publicado). */
  url: string;
  /** A da variante comprada primeiro, depois as outras da página. */
  images: string[];
  /** Partes da PrimeFlow com este artigo. */
  parts: ComparePart[];
};

const norm = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/\s+/g, " ").trim();

const GOODS = "(?:artigo|produto|casaco|blusao|modelo|cor|tecido|material|peca|roupa|calca|camisola|vestido|bota|sapato)(?:e?s)?";
/** O que pode ser diferente sem ser o artigo: tira-se antes de procurar. */
const NOT_GOODS = /\b(?:morada|endereco|prazo|data|pagamento|valor|preco|montante|nome|numero|email)s?\b(?: \w+){0,3} diferentes?\b/g;

const DIFFERENT = new RegExp(
  [
    // PT, a língua em que a rotina escreve o motivo e a tradução
    "nao (?:me |lhe |nos )?(?:correspond|coincid)",
    "(?<!tamanho |tamanhos )diferentes? (?:d[aeo]s?|ao|a|em relacao)\\b",
    `${GOODS} (?:muito |completamente |totalmente )?diferentes?\\b`,
    "(?:e|sao|era|eram|parecia|parece) (?:muito |completamente |totalmente |bem )?diferentes?\\b",
    "(?:recebeu|recebi|enviaram(?:-me)?|mandaram(?:-me)?|chegou(?:-me)?) (?:um |uma )?outr[oa]s? (?!(?:resposta|mensagem|email|encomenda|fatura|vez|parte|pacote|confirmacao|numero|reembolso|link|morada|rastreio)\\b)",
    `${GOODS} (?:errad|trocad)[oa]s?`,
    "nao (?:e|sao|era|eram) [oa]s? (?:mesm[oa]s?|anunciad[oa]s?|que (?:encomend|compr|pedi|esta|aparec|vi)|d[aeo]s? (?:foto|imag|site|anuncio))",
    `(?:nao (?:e|sao|era|eram) (?:[oa]s? )?${GOODS} que|${GOODS} que nao (?=encomend|compr|pedi)) ?(?:encomend|compr|pedi|esta|aparec|vi)`,
    "nao (?:e|sao|era|eram) (?:como|igua(?:l|is))",
    "nao se parec\\w* (?:com|a[os]?)\\b|nao parec\\w* (?:[oa]s? )?mesm[oa]",
    "nao (?:e|esta) (?:conforme|coerente)|nao conform|falta de conformidade",
    "nada a ver",
    // IT
    "non (?:mi )?corrispond",
    "divers[oaie] d[ae]\\w*|(?:completamente|totalmente) divers[oaie]|difform|non conform",
    "(?:articolo|prodotto|capo) (?:sbagliat|errat)o",
    // EN
    "different (?:from|to|than|item|product|coat|jacket)|(?:doesn'?t|does not|don'?t|do not) match|wrong (?:item|product|colou?r)|not (?:as|what) (?:described|pictured|shown|advertised|i ordered)|nothing like",
    // DE, NL
    "entspricht nicht|falsche[rsn]? (?:artikel|produkt|ware)|komt niet overeen|verkeerde? (?:artikel|product)",
  ].join("|"),
);

/** «Não correspondeu às expectativas» é não ter gostado, não é outro artigo. */
const EXPECTED = /\b(?:correspond|corrispond)\w*(?: \w+){1,3} (?:expe[ct]*ativ|aspettativ)\w*/g;

/** Pedir uma troca por algo diferente não é dizer que veio outro. */
const WANTS_OTHER = /\b(?:(?:troc|substitu|mud)\w*(?: \w+){0,4} (?:por|para) (?:um|uma|outro|outra) \w+|quer uma? \w+) diferentes?\b(?! d[aeo]s?\b)/g;

/** O cliente diz que o que recebeu não é o que está anunciado. */
export function saysDifferent(c: Pick<CsCaseView, "complaintReason" | "requests" | "lastCustomerEmailPt" | "lastCustomerEmailOriginal"> & { issueType: string }): boolean {
  if (c.issueType === "artigo_errado") return true;
  return [c.complaintReason, c.requests, c.lastCustomerEmailPt || c.lastCustomerEmailOriginal].some((t) => DIFFERENT.test(norm(t).replace(EXPECTED, "").replace(NOT_GOODS, "").replace(WANTS_OTHER, "")));
}

/** Chave da resposta dada pela encomenda inteira, quando não se conseguiu ler o artigo. */
export const WHOLE_ORDER = "encomenda";

/** Um «não é o mesmo» anterior fica até haver resposta nova para esse artigo: sem isso, perdia-se o aviso da disputa por abrir. */
export function keepWrong(before: PhotoCheck["items"], now: PhotoCheck["items"]): PhotoCheck["items"] {
  const old = before.filter((b) => b.verdict === "diferente" && b.key !== WHOLE_ORDER && !now.some((n) => n.key === b.key));
  return [...old, ...now];
}

/** Fotografias que o caso diz ter. A rotina aumenta a contagem quando chegam novas. */
export function photoCount(c: Pick<CsCaseView, "images" | "photosLink">): number {
  return c.images.length + (c.photosLink ? Math.max(1, c.photosLink.count) : 0);
}

type CheckCase = Parameters<typeof isPending>[0] & Parameters<typeof saysDifferent>[0] & Pick<CsCaseView, "images" | "photosLink" | "photoCheck" | "pfDispute" | "orderNumber">;

/** Falta a resposta dele: a janela abre sozinha com o caso, e «Aprovar» leva primeiro a ela. */
export function needsPhotoCheck(c: CheckCase): boolean {
  const n = photoCount(c);
  if (!n || !/\d{3,}/.test(c.orderNumber) || !isPending({ ...c, miaNews: null }) || c.decision || c.pfDispute) return false;
  if (c.photoCheck?.items.length && c.photoCheck.photoCount === n) return false;
  return saysDifferent(c);
}

export const ordersOf = (orderNumber: string): string[] => [...new Set(orderNumber.match(/\d{3,}/g) ?? [])].slice(0, 5);
/** «1003-A-1» é da encomenda 1003. */
export const orderOfPart = (part: string): string => /^#?(\d+)/.exec(part)?.[1] ?? "";

export type OrderLine = Omit<CompareItem, "key" | "parts">;

/**
 * Junta as linhas iguais (o segundo artigo de uma oferta depois da compra é uma linha à parte) e liga cada artigo às
 * suas partes da PrimeFlow, pelo título e pela variante. As partes que não ligam a nenhum ficam à parte, para escolher à mão.
 */
export function buildItems(lines: OrderLine[], parts: ComparePart[]): { items: CompareItem[]; others: ComparePart[] } {
  const items = new Map<string, CompareItem>();
  for (const l of lines) {
    const key = norm(`${l.order}|${l.title}|${l.variant}`);
    const seen = items.get(key);
    if (seen) seen.quantity += l.quantity;
    else items.set(key, { ...l, key, parts: [] });
  }
  const others: ComparePart[] = [];
  // Depois de um reenvio, a PrimeFlow mostra a mesma parte duas vezes, e uma disputa apanha as duas linhas.
  const merged = new Map<string, ComparePart>();
  for (const p of parts) {
    const seen = merged.get(p.number);
    merged.set(p.number, seen ? { ...seen, quote: seen.quote + p.quote, blocked: seen.blocked || p.blocked } : p);
  }
  for (const p of merged.values()) {
    const it = [...items.values()].find((i) => i.order === orderOfPart(p.number) && norm(p.item) === norm([i.title, i.variant].filter(Boolean).join(" / ")));
    if (it) it.parts.push(p);
    else others.push(p);
  }
  return { items: [...items.values()], others };
}

export type DisputeSolution = "reembolso" | "reenviar";
export type DisputeLine = { part: string; item: string; url: string };

/** Texto ao fornecedor. Não fala de custos: um reenvio por artigo errado é sempre a cargo dele, e não se lhe pergunta. */
export function wrongItemMessage(lines: DisputeLine[], solution: DisputeSolution, sitePhotos: number): { en: string; pt: string } {
  const many = lines.length > 1;
  const list = (word: string, page: string) => lines.map((l) => `${word}: ${l.part.replace(/^#/, "")}, ${l.item}.${l.url ? ` ${page}: ${l.url}` : ""}`);
  const en = [
    many ? "The customer received different items from the ones ordered." : "The customer received a different item from the one ordered.",
    ...list("Ordered", "Product page"),
    !sitePhotos
      ? "The photos show what the customer received."
      : sitePhotos === 1
        ? "The first photo is from our product page. The others show what the customer received."
        : `The first ${sitePhotos} photos are from our product pages. The others show what the customer received.`,
    solution === "reenviar" ? (many ? "Please resend the correct items." : "Please resend the correct item.") : many ? "Please refund these items." : "Please refund this item.",
  ];
  const pt = [
    many ? "O cliente recebeu artigos diferentes dos que encomendou." : "O cliente recebeu um artigo diferente do que encomendou.",
    ...list("Encomendado", "Página do produto"),
    !sitePhotos
      ? "As fotografias mostram o que o cliente recebeu."
      : sitePhotos === 1
        ? "A primeira fotografia é da nossa página. As outras mostram o que o cliente recebeu."
        : `As primeiras ${sitePhotos} fotografias são das nossas páginas. As outras mostram o que o cliente recebeu.`,
    solution === "reenviar" ? (many ? "Pedimos o reenvio dos artigos certos." : "Pedimos o reenvio do artigo certo.") : many ? "Pedimos o reembolso destes artigos." : "Pedimos o reembolso deste artigo.",
  ];
  return { en: en.join("\n"), pt: pt.join("\n") };
}

/** O texto pede o contrário da solução escolhida (editado à mão): a disputa não se cancela, por isso não segue. */
export function messageContradicts(message: string, solution: DisputeSolution): boolean {
  const refund = /\b(?:refund|reimburse|money back)/i.test(message);
  const resend = /\b(?:re-?send|re-?ship|replacement|send (?:the|a) (?:correct|right|new))/i.test(message);
  return solution === "reenviar" ? refund && !resend : resend && !refund;
}

/** Nota que acompanha a rejeição da proposta: a rotina escreve outra, com as regras das fotografias do ficheiro 22. */
export function newReplyNote(parts: string[], solution: DisputeSolution): string {
  return (
    `Vi as fotografias: não é o mesmo artigo. Já abri a disputa na PrimeFlow (${parts.join(", ")}), a pedir ${solution === "reenviar" ? "o reenvio" : "o reembolso"}. Não abrir outra. ` +
    "Escrever um texto novo ao cliente: agradecer as fotografias e dizer que estamos a avaliar a situação e que voltamos a escrever com a resposta. " +
    "Não falar de fornecedores nem de disputas, não dizer que o artigo corresponde ao encomendado, não prometer reenvio nem reembolso e não oferecer 10% nem 50%." +
    (solution === "reenviar"
      ? " O reenvio está decidido: não dar ao cliente a escolha entre reenvio e reembolso, nem pedir o artigo de volta. " +
        "Quando a Mia confirmar o reenvio, propor outro email: vamos enviar-lhe o artigo novo, sem custos, e pode ficar com o que recebeu."
      : "")
  );
}
