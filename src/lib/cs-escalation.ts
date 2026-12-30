import type { CsCaseView, CsDecision, CsStatus } from "@/lib/cs-types";

/**
 * Encomendas escaladas pelo Emanuel (pedido de 30/12/2026). Carregar em «Escalar» num caso escala a encomenda inteira:
 * a marca fica gravada nesse caso (campo `escalation`) e vale para todos os casos dessa encomenda, também os que chegarem depois.
 * Fica num campo próprio porque as rotinas limpam a decisão e o estado quando o cliente volta a escrever.
 */

/** O que fica gravado no caso em que se carregou em «Escalar». */
export type Escalation = { at?: Date | string | null; note?: string | null; /** Estado do caso antes de ser escalado, para o repor. */ fromStatus?: string | null } | null | undefined;

export type EscalationSource = { id: string; store: string; orderNumber: string; escalation?: Escalation };

const CLOSED: readonly string[] = ["respondido", "resolvido"];

export const isClosedCase = (status: string) => CLOSED.includes(status);

export const isEscalatedAt = (e: Escalation): boolean => !!e?.at;

/** As encomendas de um caso, com a loja: a numeração repete-se entre lojas, menos nas duas da RivaSylt, que são a mesma. */
export function orderKeys(c: { store: string; orderNumber: string }): string[] {
  const shop = c.store.startsWith("rivasylt") ? "rivasylt" : c.store;
  return [...new Set(c.orderNumber.match(/\d{3,}/g) ?? [])].map((n) => `${shop}:${n}`);
}

/** O mesmo caso, ou outro da mesma encomenda. Sem número de encomenda, só o próprio. */
export function sameOrder(a: EscalationSource, b: EscalationSource): boolean {
  if (a.id === b.id) return true;
  const keys = orderKeys(a);
  return orderKeys(b).some((k) => keys.includes(k));
}

/**
 * A marca que um caso mostra: a mais recente da sua encomenda, ou null. Um caso fechado não mostra nenhuma, mas a encomenda
 * continua escalada: se reabrir, a marca volta.
 */
export function escalationOf(
  c: EscalationSource & { status: CsStatus; decision: CsDecision | null; decidedAt?: Date | null },
  sources: EscalationSource[],
): CsCaseView["escalated"] {
  if (isClosedCase(c.status)) return null;
  const time = (s: EscalationSource) => new Date(s.escalation!.at!).getTime();
  const own = isEscalatedAt(c.escalation);
  const [last] = [...sources, ...(own ? [c] : [])].filter((s) => isEscalatedAt(s.escalation) && sameOrder(c, s)).sort((a, b) => time(b) - time(a));
  if (!last) return null;
  // Escalado e ainda sem outra decisão dele: continua à espera, mesmo que uma rotina tenha mudado o estado do caso.
  const undecided = own && !(c.decidedAt && c.decidedAt.getTime() > time(c));
  return { at: new Date(time(last)).toISOString(), note: (own && c.escalation?.note) || last.escalation?.note || "", undecided };
}

/** Estado a repor quando se retira a marca a um caso que ainda está como ficou ao escalar. */
export function statusBefore(e: Escalation): CsStatus {
  const s = e?.fromStatus;
  return s === "escalar" || s === "reembolso" ? s : "para_aprovar";
}

