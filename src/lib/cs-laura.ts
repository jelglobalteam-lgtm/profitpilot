import type { CsDecision } from "@/lib/cs-types";

/**
 * Pedidos à Laura dentro do caso (Emanuel, 30/12/2026): quando falta uma resposta dela, o caso fica à vista nos pendentes com a
 * pergunta e as opções A, B… e não mostra nenhum email. Escolhida uma opção, aparece o email dela, por aprovar.
 *
 * O que diz se um caso espera por ela é a cronologia, que as rotinas já gravam («À ESPERA DA LAURA: …», «Decisão da Laura …»).
 * O campo `lauraAsk` junta-lhe as opções e o email preparado para cada uma. Sem ele, responde-se por escrito.
 */

type D = Date | string | null | undefined;
type Entry = { at?: D; summary?: string | null; text?: string | null };

/** Gravado pela rotina que faz a pergunta (at, question, options); a app só grava chosen, chosenAt e fromStatus. */
export type LauraAsk = {
  at?: D;
  question?: string | null;
  options?: { label?: string | null; reply?: string | null; replyPt?: string | null; /** O que nos custa escolher isto, em euros. 0 = nada; em falta = por confirmar. */ cost?: number | null; costNote?: string | null; recommended?: boolean | null }[] | null;
  chosen?: number | null;
  chosenAt?: D;
  fromStatus?: string | null;
} | null;

export type LauraOption = { letter: string; label: string; cost: number | null; costNote: string; recommended: boolean; /** Tem um email pronto a aprovar se for escolhida. */ ready: boolean };

export type LauraView = {
  /** Ainda falta a resposta dela. */
  waiting: boolean;
  question: string;
  /** Desde quando se espera (ou se esperou) por esta resposta. */
  at: string | null;
  options: LauraOption[];
  /** Opção escolhida na app. */
  chosen: number | null;
  /** O email por aprovar é o da opção escolhida. */
  emailReady: boolean;
  /** Respondeu na app e falta a rotina escrever o email. */
  answered: string | null;
  /** Identifica o que estava no ecrã: se mudar entretanto, o servidor recusa. */
  key: string;
};

const ms = (d: D) => (d ? new Date(d).getTime() || 0 : 0);
const entry = (e: Entry) => `${e.summary ?? ""}${e.text ?? ""}`.trim();
const WAITS = /^À ESPERA DA LAURA/i;
const IN_APP = /^Decisão da Laura na app/i;
/** Entradas que contam para saber se se espera por ela; também usado numa consulta à base de dados. */
export const LAURA_ENTRY = "^\\s*(À ESPERA DA LAURA|Decisão da Laura)|perguntas? à Laura[^.:]*\\bsem efeito|encerra a pergunta à Laura";
const LAURA = new RegExp(LAURA_ENTRY, "i");

/** O último pedido à Laura numa cronologia; null se nunca houve. */
export function lastLauraAsk(timeline: Entry[]): { waiting: boolean; at: number; text: string; askedAt: number | null; answer: string | null } | null {
  let ask: ReturnType<typeof lastLauraAsk> = null;
  for (const e of timeline) {
    const t = entry(e);
    if (WAITS.test(t)) ask = { waiting: true, at: ms(e.at), text: t, askedAt: null, answer: null };
    else if (!ask) continue;
    else if (LAURA.test(t)) ask = { ...ask, waiting: false, answer: IN_APP.test(t) ? t : null };
    else if (ask.waiting && /^Pergunta feita no grupo/i.test(t)) ask = { ...ask, askedAt: ms(e.at) };
    // Outra entrada depois da resposta dela: alguém já a tratou.
    else if (!ask.waiting) ask = { ...ask, answer: null };
  }
  return ask;
}

const CLOSED = "resolvido";
const TO_DECIDE = ["para_aprovar", "escalar", "reembolso"];
/** As horas são escritas pela rotina: a pergunta e as opções podem ficar com uns minutos de diferença. */
const SLACK = 10 * 60_000;

type LauraCase = { status: string; decision?: string | null; proposedReply?: string | null; timeline?: Entry[] | null; lauraAsk?: LauraAsk };

const flat = (t: LauraCase["timeline"]) => ((t ?? []) as unknown[]).flat().filter((e): e is Entry => !!e && typeof e === "object");
const optionsOf = (a: LauraAsk) => (Array.isArray(a?.options) ? a.options : []).filter((o) => !!o?.label?.trim());

/** O que o cartão mostra; null quando não há nada da Laura em aberto neste caso. */
export function lauraOf(c: LauraCase): LauraView | null {
  if (c.status === CLOSED) return null;
  const last = lastLauraAsk(flat(c.timeline));
  if (!last) return null;
  // As opções de uma pergunta anterior não servem para a nova.
  const ask = c.lauraAsk && ms(c.lauraAsk.at) >= last.at - SLACK && !(last.waiting && c.lauraAsk.chosen != null && ms(c.lauraAsk.chosenAt) < last.at) ? c.lauraAsk : null;
  const raw = optionsOf(ask);
  const chosen = !last.waiting && typeof ask?.chosen === "number" && raw[ask.chosen] ? ask.chosen : null;
  const emailReady = chosen !== null && !c.decision && TO_DECIDE.includes(c.status) && !!raw[chosen].reply?.trim() && c.proposedReply === raw[chosen].reply;
  if (!last.waiting && !emailReady && !last.answer) return null;
  const at = ms(ask?.at) || last.at;
  return {
    waiting: last.waiting,
    question: ask?.question?.trim() || last.text.replace(/^À ESPERA DA LAURA\s*[:.,]?\s*/i, ""),
    at: at ? new Date(at).toISOString() : null,
    options: raw.map((o, i) => ({
      letter: String.fromCharCode(65 + i),
      label: o.label!.trim(),
      cost: typeof o.cost === "number" ? o.cost : null,
      costNote: o.costNote?.trim() ?? "",
      recommended: !!o.recommended,
      ready: o.cost === 0 && !!o.reply?.trim(),
    })),
    chosen,
    emailReady,
    answered: last.waiting || emailReady ? null : last.answer,
    key: `${at}|${last.waiting ? "espera" : "respondido"}|${ask?.chosen ?? ""}|${last.answer ?? ""}`,
  };
}

type Shown = { status: string; decision?: string | null; proposedReply: string; decisionQuestion?: string; laura?: LauraView | null };

/** Espera pela Laura, em qualquer estado. */
export const waitsForLaura = (c: { laura?: LauraView | null }): boolean => !!c.laura?.waiting;
/** Há opções e nenhuma escolhida: não há email para aprovar, nem no ecrã nem no servidor. */
export const mustChoose = (c: { laura?: LauraView | null }): boolean => !!c.laura?.waiting && c.laura.options.length > 0;

/**
 * O próximo passo é só da Laura: o caso não conta como pendente do Emanuel. Um caso que espera por ela mas já tem uma
 * resposta por aprovar que não depende disso (um ponto de situação) ou uma pergunta para ele fica nas duas listas.
 */
export function heldByLaura(c: Shown): boolean {
  if (!waitsForLaura(c)) return false;
  if (!TO_DECIDE.includes(c.status)) return true;
  if (c.decision === "aprovado" || c.decision === "aprovado_com_edicao") return false;
  const hasReply = !!c.proposedReply.trim() && !/^\s*\[Sem resposta proposta/i.test(c.proposedReply);
  return mustChoose(c) || (!hasReply && !c.decisionQuestion?.trim());
}

/** Respondeu na app e o caso não tem email por aprovar: falta a rotina. */
export const answeredByLaura = (c: Shown): boolean => !!c.laura?.answered && !TO_DECIDE.includes(c.status);

export type LauraAnswer = { option: number } | { text: string } | { dropped: true };

/** Porque é que o email da opção não fica já por aprovar; "" = fica. */
export function emailBlocker(i: { option: { reply?: string | null; cost?: number | null } | null; decision?: string | null; status: string; sending: boolean; compensationOpen: boolean; customerWroteAfter: boolean }): string {
  if (!i.option) return "A resposta foi escrita à mão.";
  if (!i.option.reply?.trim()) return "Esta opção não tem um email preparado.";
  if (i.option.cost !== 0) return "Vamos confirmar os dados desta opção.";
  if (i.sending || (TO_DECIDE.includes(i.status) && (i.decision === "aprovado" || i.decision === "aprovado_com_edicao"))) return "Há outra resposta aprovada, ainda por enviar.";
  if (i.compensationOpen) return "O caso tem uma compensação por acabar.";
  if (i.customerWroteAfter) return "O cliente voltou a escrever depois da pergunta.";
  return "";
}

const euro = (n: number) => `${n.toFixed(2).replace(".", ",")} €`;
export const costLabel = (o: Pick<LauraOption, "cost" | "costNote">): string =>
  o.costNote || (o.cost === null ? "Custo por confirmar" : o.cost === 0 ? "Sem custo" : `Custo: até ${euro(o.cost)}`);

/** O que fica na cronologia. As rotinas procuram «Decisão da Laura» no início. */
export function answerEntry(a: LauraAnswer, option: LauraOption | null, when: string, ready: boolean): string {
  if ("dropped" in a) return `Decisão da Laura já não é precisa, indicado na app a ${when}. A pergunta não se repete.`;
  if ("text" in a) return `Decisão da Laura na app, ${when}: «${a.text.trim()}». CUSTO: nenhum aceite na app.`;
  const cost = option!.cost === null ? "por confirmar" : option!.cost === 0 ? `sem custo${option!.costNote ? ` (${option!.costNote})` : ""}` : `até ${euro(option!.cost)}`;
  return `Decisão da Laura na app, ${when}: opção ${option!.letter}, «${option!.label}». CUSTO: ${cost}.${ready ? " Proposta da opção escolhida, para aprovar." : ""}`;
}

/** Estado a repor quando se troca uma opção com email por uma resposta escrita: o email sai dos pendentes. */
export const statusBefore = (s: string | null | undefined): string => (s && !TO_DECIDE.includes(s) && s !== CLOSED ? s : "a_aguardar_fornecedor");

/** Campos do caso que a decisão limpa quando entra o email de uma opção. */
export const CLEAN_DECISION = { decision: null as CsDecision | null, decidedAt: null, decidedBy: null, managerNote: "", decisionQuestion: "", costPromise: null, templateId: "", templateLabel: "" };
