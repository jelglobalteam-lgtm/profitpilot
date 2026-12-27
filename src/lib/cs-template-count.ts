import { historyKind } from "@/lib/cs-card-format";

/**
 * Aprovações necessárias, sem edição, para um template poder passar a seguir sozinho
 * (decisão do Emanuel de 19/12/2026; antes eram 20).
 */
export const AUTONOMY_THRESHOLD = 27;

type TimelineEntry = { at?: Date | string | null; role?: string | null; summary?: string | null };

export type TemplateCountInput = {
  /** Decisão que o Emanuel está a tomar agora. */
  decision: string;
  timeline?: TimelineEntry[] | null;
  /** Último envio ao cliente pela ligação de email. */
  sendState?: { stage?: string | null; at?: Date | string | null } | null;
  /** Datas das rejeições do Emanuel neste caso (cs_events, tipo decisao:rejeitado). */
  rejectedAt?: (Date | string)[];
};

export type TemplateCountField = "approvedClean" | "approvedEdited";

const time = (d: Date | string | null | undefined) => (d ? new Date(d).getTime() : NaN);

/**
 * Notas do Chefe que não são sobre o texto ao cliente: conferiu a compensação ou uma alteração na encomenda, ou só refez
 * a pergunta de decisão. Qualquer outra conta como revisão do texto: na dúvida é editada, porque uma aprovação limpa a
 * mais aproxima o template do envio sem aprovação.
 */
const OTHER_CHECK =
  /^(?:compensa[cç][aã]o conferida pelo chefe|altera[cç](?:[aã]o|[oõ]es) validadas? pelo chefe|pergunta de decis[aã]o refeita pelo chefe|data no futuro corrigida pelo chefe)\b/i;

/** A proposta conferida, sem mais nada escrito. Uma lista de verbos («corrigi», «tirei»…) fura-se sempre. */
const BARE_CHECK = /^(?:proposta )?conferid[ao] pelo chefe\.?$/i;

/** Conferida, ou com uma nota, e a dizer por palavras que o texto ficou igual, sem ressalvas («…, só a saudação»). */
const SAID_KEPT = /^(?:(?:proposta )?conferid[ao] pelo chefe|nota do chefe)\b[\s\S]*\b(?:texto n[aã]o alterado|texto igual|o texto (?:ao cliente )?n[aã]o mudou)\s*(?:$|[.;:)])/i;

/** Partes dessas notas que falam de mudar e não são sobre o texto ao cliente. */
const NOT_THE_TEXT =
  /\bo texto (?:ao cliente )?n[aã]o mudou\b|\btexto n[aã]o alterado\b|\bshopify n[aã]o alterado\b|^pergunta de decis[aã]o refeita\b|^data no futuro corrigida\b|\ba pergunta passou a\b|\bn[aã]o foi acrescentad[ao]\b|\bacrescentad[ao] [aà] pergunta\b/gi;

/** Uma nota de conferência que também diz que se mudou alguma coisa conta como revisão. */
const CHANGED =
  /\b(?:exceto|salvo|corrig|reescr|revist|refeit|refiz|refaz|ajust(?:ei|ad)|troquei|trocad|atualiz(?:ei|ou|ad)|acrescent|adicion|coloquei|escrevi|inclu[ií]|inseri|reduzi|retir(?:ei|ou|ad)|tir(?:ei|ou|ad)|mud(?:ei|ou|ad)|alter(?:ei|ou|ad)|substitu|encurt|simplif|melhor(?:ei|ou|ad)|junt(?:ei|ou|ad)|remov|apag|elimin|cort(?:ei|ou|ad)|pus\b|posto\b|passou a|texto novo|nova vers[aã]o)/i;

/** O Chefe mudou o texto que ia para o cliente? */
export function revisedText(entry: { role?: string | null; summary?: string | null }): boolean {
  const summary = (entry.summary ?? "").trim();
  // Uma nota do Chefe pode falar também do Emanuel ou de um envio retido: conta na mesma. O que o cliente escreveu e o que se enviou, não.
  if (entry.role === "cliente" || entry.role === "nos" || !/\bchefe\b/i.test(summary)) return false;
  if (BARE_CHECK.test(summary)) return false;
  return !(OTHER_CHECK.test(summary) || SAID_KEPT.test(summary)) || CHANGED.test(summary.replace(NOT_THE_TEXT, " "));
}

/**
 * Início da proposta que está a ser aprovada: o último envio ao cliente (envio pela ligação de email
 * ou entrada "enviado ao cliente" da cronologia). Sem envio anterior, conta o caso todo.
 */
export function proposalRoundStart(input: Pick<TemplateCountInput, "timeline" | "sendState">): number {
  let start = 0;
  if (input.sendState?.stage === "enviado") {
    const t = time(input.sendState.at);
    if (!Number.isNaN(t)) start = t;
  }
  for (const e of input.timeline ?? []) {
    if (historyKind({ role: e.role ?? undefined, summary: e.summary ?? "" }) !== "nos") continue;
    const t = time(e.at);
    if (!Number.isNaN(t) && t > start) start = t;
  }
  return start;
}

/**
 * Contador do template a que soma esta aprovação (decisão do Emanuel de 19/12/2026).
 * Só é aprovação limpa um "aprovado" sem rejeição do Emanuel nem mudança do texto pelo Chefe desde o último
 * envio ao cliente; tudo o resto conta como editado. O Chefe conferir e deixar o texto como estava não conta
 * (27/12/2026). Não é aprovação: null.
 */
export function templateCountField(input: TemplateCountInput): TemplateCountField | null {
  if (input.decision === "aprovado_com_edicao") return "approvedEdited";
  if (input.decision !== "aprovado") return null;
  const start = proposalRoundStart(input);
  const rejected = (input.rejectedAt ?? []).some((d) => {
    const t = time(d);
    return Number.isNaN(t) || t > start;
  });
  if (rejected) return "approvedEdited";
  const revisedByChefe = (input.timeline ?? []).some((e) => {
    if (!revisedText(e)) return false;
    const t = time(e.at);
    // Sem data não se sabe a que proposta pertence: por prudência, conta como revista.
    return Number.isNaN(t) || t > start;
  });
  return revisedByChefe ? "approvedEdited" : "approvedClean";
}
