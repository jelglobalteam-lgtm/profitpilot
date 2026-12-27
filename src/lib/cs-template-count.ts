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
 * Entradas do Chefe que não mexem no texto ao cliente: conferiu a proposta, a compensação ou uma alteração na
 * encomenda, deixou uma nota ou só refez a pergunta de decisão. Qualquer outra conta como revisão do texto: na dúvida
 * é editada, porque uma aprovação limpa a mais aproxima o template do envio sem aprovação.
 */
const CHEFE_KEPT_TEXT =
  /^(?:proposta |compensa[cç][aã]o )?conferid[ao] pelo chefe\b|^altera[cç](?:[aã]o|[oõ]es) validadas? pelo chefe\b|^nota do chefe\b|^pergunta de decis[aã]o refeita pelo chefe\b|^data no futuro corrigida pelo chefe\b|\bo texto (?:ao cliente )?n[aã]o mudou\b/i;

/** O Chefe mudou o texto que ia para o cliente? */
export function revisedText(entry: { role?: string | null; summary?: string | null }): boolean {
  const summary = entry.summary ?? "";
  return historyKind({ role: entry.role ?? undefined, summary }) === "chefe" && !CHEFE_KEPT_TEXT.test(summary.trim());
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
