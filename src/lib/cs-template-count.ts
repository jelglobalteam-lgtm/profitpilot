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
 * Só é aprovação limpa um "aprovado" sem rejeição do Emanuel nem revisão do Chefe desde o último
 * envio ao cliente; tudo o resto conta como editado. Não é aprovação: null.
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
    if (historyKind({ role: e.role ?? undefined, summary: e.summary ?? "" }) !== "chefe") return false;
    const t = time(e.at);
    // Sem data não se sabe a que proposta pertence: por prudência, conta como revista.
    return Number.isNaN(t) || t > start;
  });
  return revisedByChefe ? "approvedEdited" : "approvedClean";
}
