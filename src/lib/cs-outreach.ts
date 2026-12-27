import { headline } from "@/lib/cs-card-format";
import { customerWroteIn, isSentEntry } from "@/lib/cs-contact";

/**
 * Casos em que somos nós a escrever sem o cliente ter escrito nada de novo (pedido do Emanuel, 22/12/2026, #1001 e #1002):
 * o último email dele já foi respondido e a proposta trata de outra coisa (entrega falhada, rastreio prometido, 2.ª resposta).
 * Só lê a cronologia e a proposta; não muda dados nem regras.
 */

export type OutreachKind =
  | "entrega_falhada"
  | "morada"
  | "sem_stock"
  | "cancelamento"
  | "compensacao"
  | "expedida"
  | "envio"
  | "troca"
  | "sem_resposta"
  | "atraso"
  | "seguimento";

export type Outreach = {
  kind: OutreachKind;
  /** Motivo do email em linguagem simples. */
  title: string;
  /** O que a rotina registou ao preparar a proposta ("" se não registou nada). */
  note: string;
  /** Quando a rotina preparou a proposta. */
  at: string | null;
  /** Quando respondemos ao último email do cliente (null se ele nunca escreveu e nunca lhe escrevemos). */
  answeredAt: string | null;
  /** Essa resposta: texto do email, se ficou guardado; senão o resumo da rotina. */
  answer: { pt: string; original: string; summary: string } | null;
  /** O último email do cliente era só de cortesia: não teve resposta nem precisava. */
  courtesy: boolean;
  /** Tínhamos dito ao cliente que voltávamos a escrever. */
  promised: boolean;
  /** O caso estava arquivado e voltou a abrir. */
  reopenedAt: string | null;
};

type Entry = { at: string | null; summary: string; role?: string; emailOriginal?: string; emailPt?: string };

export type OutreachInput = {
  status: string;
  proposedReply: string;
  proposedReplyPt: string;
  timeline: Entry[];
  /** Há algum email do cliente registado no caso. */
  customerWrote: boolean;
  lastCustomerAt: string;
  followUpProposedAt?: string | null;
  /** Template da proposta por aprovar: diz de que trata o email, mesmo quando a nota fala também do que já saiu. */
  templateLabel?: string;
};

/** Notas que não explicam a proposta: revisões do chefe, pedidos à Mia e respostas dela. */
const NOT_A_REASON = /^(proposta|altera[cç](ão|ões)) (conferida|revista|validadas?)|^pedido enviado|^mia\b/i;
/** Notas em que a rotina diz que preparou uma proposta. */
const PROPOSAL = /propost|para aprovar|seguimento|reabert|\d\.ª resposta/i;
/** O cliente escreveu e a nota não começa por o dizer ("Novo formulário", "o cliente voltou a escrever"): na dúvida, não é iniciativa nossa. */
const CUSTOMER_HINT = /\bnovo (email|formul[áa]rio|contacto|pedido)\b|\bcliente (voltou a escrever|respondeu|escreveu|insistiu)\b/i;
/** Email do cliente arrumado sem resposta por não pedir nada (regra R6 das rotinas). */
const COURTESY = /\bcortesia\b/i;
const ARCHIVED = /^arquivad/i;

const TITLE: Record<OutreachKind, string> = {
  entrega_falhada: "A entrega falhou",
  morada: "Há um problema com a morada",
  sem_stock: "O artigo está esgotado",
  cancelamento: "2.ª resposta ao pedido de cancelamento",
  compensacao: "A compensação foi executada",
  expedida: "A encomenda foi expedida: segue o rastreio",
  envio: "Há novidades do envio",
  troca: "Resposta sobre a troca",
  sem_resposta: "O cliente não respondeu ao nosso último email",
  atraso: "O pacote está sem movimento",
  seguimento: "Seguimento do nosso último email",
};

/** Templates que só servem para um motivo. Os outros não decidem o título: fala a nota da rotina. */
const TEMPLATE_KIND: [RegExp, OutreachKind][] = [
  [/^morada (por confirmar|com erro)/i, "morada"],
  [/^entrega falhada/i, "entrega_falhada"],
  [/^devolu[cç][aã]o autorizada sem not[ií]cias do cliente/i, "sem_resposta"],
];
/** A nota conta que a 2.ª resposta já seguiu: o email por aprovar é outro. */
const SECOND_REPLY_SENT = /2\.ª resposta[^.;]{0,60}\b(saiu|seguiu|enviada)\b/i;

function kindOf(note: string, reply: string, customerWrote: boolean, template: string): OutreachKind {
  const byTemplate = TEMPLATE_KIND.find(([re]) => re.test(template.trim()));
  if (byTemplate) return byTemplate[1];
  if (/entrega falhad|falhou a entrega|tentativa de entrega/i.test(note)) return "entrega_falhada";
  if (/2\.ª resposta/i.test(note) && /cancelamento/i.test(note) && !SECOND_REPLY_SENT.test(note)) return "cancelamento";
  if (!customerWrote && /sem stock|esgotad/i.test(note)) return "sem_stock";
  if (!customerWrote && /morada/i.test(note)) return "morada";
  if (/(reembolso|compensa[cç][aã]o|cr[eé]dito)[^.;]{0,40}\b(executad|emitid)/i.test(note)) return "compensacao";
  // "Segue o rastreio" só se a proposta o levar mesmo.
  if (/(?<!n[ãa]o )\bexpedida a \d/i.test(note) && /parcelpanel|rastreio|\b(4PX|YT|JSEL)\w{8,}/i.test(reply)) return "expedida";
  if (/\btroca (prometida|pedida)|seguimento da troca/i.test(note)) return "troca";
  if (/voltou a mexer|rastreio mexeu|j[áa] se move|\bentregue (a|à|ao)\b/i.test(note)) return "envio";
  if (/dias sem resposta|perguntar se recebeu/i.test(note)) return "sem_resposta";
  if (/sem movimento|sem eventos novos/i.test(note)) return "atraso";
  if (/\bin transit\b|em tr[âa]nsito|em entrega/i.test(note)) return "envio";
  return "seguimento";
}

/** null quando a proposta responde a um email do cliente (o caso normal) ou quando não há proposta por enviar. */
export function outreachOf(c: OutreachInput): Outreach | null {
  if (c.status !== "para_aprovar" && c.status !== "reembolso" && c.status !== "escalar") return null;
  if (!c.proposedReply.trim() || /^\s*\[Sem resposta proposta/i.test(c.proposedReply)) return null;

  const time = (t: Entry) => (t.at ? Date.parse(t.at) : NaN);
  let sent = -1;
  c.timeline.forEach((t, i) => {
    if (t.at && isSentEntry(t) && (sent === -1 || time(t) >= time(c.timeline[sent]))) sent = i;
  });
  if (sent === -1 && c.customerWrote) return null;
  const sentMs = sent === -1 ? -Infinity : time(c.timeline[sent]);

  // Emails do cliente ainda por responder: depois do nosso envio, pela hora ou pela ordem de registo (um email que chegou
  // enquanto a resposta saía tem hora anterior). Os de cortesia, arrumados sem resposta, não contam.
  const after = c.timeline.filter((t, i) => i !== sent && t.at && (time(t) >= sentMs || (i > sent && customerWroteIn(t))));
  const received = after.filter((t) => customerWroteIn(t));
  if (received.some((t) => !COURTESY.test(t.summary))) return null;
  const courtesy = received.length > 0;
  if (!courtesy && c.customerWrote && Date.parse(c.lastCustomerAt) >= sentMs) return null;
  if (after.some((t) => !customerWroteIn(t) && CUSTOMER_HINT.test(t.summary))) return null;

  const notes = after.filter((t) => t.role !== "nos" && !customerWroteIn(t) && t.summary.trim() && !NOT_A_REASON.test(t.summary.trim()) && !ARCHIVED.test(t.summary.trim()));
  const reason = [...notes].reverse().find((t) => PROPOSAL.test(t.summary)) ?? notes[notes.length - 1];
  const summary = reason?.summary ?? "";
  const kind = kindOf(summary, `${c.proposedReply}\n${c.proposedReplyPt}`, c.customerWrote, c.templateLabel ?? "");

  const archived = after.some((t) => ARCHIVED.test(t.summary.trim()));
  const s = sent === -1 ? null : c.timeline[sent];
  const head = headline(summary, 220).head;
  return {
    kind,
    title: TITLE[kind],
    note: head.charAt(0).toUpperCase() + head.slice(1),
    at: reason?.at ?? null,
    answeredAt: s?.at ?? null,
    answer: s ? { pt: s.emailPt ?? "", original: s.emailOriginal ?? "", summary: s.summary } : null,
    courtesy,
    promised: !!c.followUpProposedAt && Date.parse(c.followUpProposedAt) > sentMs,
    reopenedAt: archived ? (reason?.at ?? null) : null,
  };
}

/**
 * Desde quando a proposta de um caso «Escrevemos nós» espera decisão: a primeira nota de proposta depois do nosso último
 * email. O "at" do caso é o da nota mais recente, que avança sempre que a rotina escreve no caso.
 */
export function outreachSince(timeline: Entry[], o: Pick<Outreach, "at" | "answeredAt">): string | null {
  const sent = o.answeredAt ? Date.parse(o.answeredAt) : -Infinity;
  const proposed = timeline
    .filter((t) => t.at && Date.parse(t.at) > sent && !customerWroteIn(t) && /propost|para aprovar/i.test(t.summary))
    .map((t) => Date.parse(t.at!));
  if (o.at) proposed.push(Date.parse(o.at));
  return proposed.length ? new Date(Math.min(...proposed)).toISOString() : null;
}
