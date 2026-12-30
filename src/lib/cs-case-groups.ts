import { answeredByLaura, heldByLaura } from "@/lib/cs-laura";
import type { CsCaseView, CsClass, CsStatus } from "@/lib/cs-types";

/**
 * Filtros do ecrã Casos (Atendimento). Separado do componente para se poder testar.
 * Regra de 20/12/2026 (Emanuel): um caso já aprovado não fica pendente. Os filtros por tema
 * (Moradas, Cancelamentos, Ameaças de chargeback) mostram só o que ainda espera uma decisão dele.
 */

export type CaseGroup = CsStatus | "aprovado" | "rejeitado" | "rotina" | "conferir" | "pendente" | "moradas" | "cancelamentos" | "ameaca" | "escalados" | "laura";

type GroupCase = Pick<CsCaseView, "status" | "decision" | "proposedReply" | "issueType" | "threat"> & {
  compensation?: { hold: string | null } | null;
  decisionQuestion?: string;
  miaNews?: CsCaseView["miaNews"];
  escalated?: CsCaseView["escalated"];
  laura?: CsCaseView["laura"];
};

/** Um estorno tem prazo no banco: nunca sai da vista do Emanuel. */
const BANK_DEADLINE = /\b(estornos?|consultas? de pagamento|chargebacks?|contesta(ção|ções))(?![a-zà-ú])/i;

/**
 * A Mia escreveu sobre a encomenda e ainda ninguém conferiu se a resposta proposta continua certa (Emanuel, 30/12/2026):
 * sai dos pendentes dele até a rotina reescrever a pergunta ou a validação a conferir (mia-review.ts).
 */
export function heldForMia(c: { status: string; decision: string | null; decisionQuestion?: string; miaNews?: unknown }): boolean {
  return !!c.miaNews && !c.decision && ["para_aprovar", "escalar", "reembolso"].includes(c.status) && !BANK_DEADLINE.test(c.decisionQuestion ?? "");
}

/**
 * Caso sem proposta: a rotina deixou o texto de aviso no lugar da resposta. O trabalho é da rotina, não do Emanuel
 * (decisão de 15/12/2026: nunca fica pendente dele um tema que está pendente da rotina).
 */
export function isPlaceholder(c: Pick<CsCaseView, "proposedReply">): boolean {
  return /^\s*\[Sem resposta proposta/i.test(c.proposedReply);
}

/** Um caso com decisão do Emanuel mas ainda por tratar deixa de contar como "para aprovar". */
export function groupOf(c: GroupCase): CaseGroup {
  const decidable = c.status === "para_aprovar" || c.status === "reembolso";
  if (decidable && (c.decision === "aprovado" || c.decision === "aprovado_com_edicao")) {
    // Compensação parada à espera dele: nem se executa nem o email sai, por isso o caso continua a ser do Emanuel.
    if (c.compensation?.hold) return c.status;
    return "aprovado";
  }
  // Falta a resposta da Laura: a lista é dela até responder (30/12/2026). Respondida por escrito, é a rotina que escreve o email.
  if (heldByLaura(c)) return "laura";
  if (answeredByLaura(c)) return "rotina";
  if (decidable && c.decision === "rejeitado") return "rejeitado";
  if ((decidable || c.status === "escalar") && !c.decision && isPlaceholder(c)) return "rotina";
  if (heldForMia(c)) return "conferir";
  return c.status;
}

/** Casos que esperam uma ação do Emanuel: para aprovar, à espera de decisão e reembolsos. */
export function isPending(c: GroupCase): boolean {
  const g = groupOf(c);
  // Rejeitados (a rotina reescreve), aprovados (a rotina envia), casos sem proposta e por conferir estão com a rotina.
  if (g === "aprovado" || g === "rejeitado" || g === "rotina" || g === "conferir" || g === "laura") return false;
  // Moradas: só com proposta para aprovar ou escaladas; à espera do cliente são das rotinas (19/12/2026).
  return g === "para_aprovar" || g === "escalar" || g === "reembolso";
}

/**
 * Pedidos de confirmação ou alteração de morada que esperam o Emanuel.
 * Aprovados, à espera do cliente ou do fornecedor e fechados estão com as rotinas (20/12/2026).
 */
export function isAddress(c: GroupCase): boolean {
  return c.issueType === "alteracao_morada" && isPending(c);
}

/**
 * Pedidos de cancelamento que esperam o Emanuel (1.ª e 2.ª resposta do 3b).
 * Já respondidos e à espera do cliente, do fornecedor ou da equipa não entram (27/12/2026): ficam no filtro
 * «Com a rotina ou à espera» e em «Prazos e alertas» se passarem do prazo.
 */
export function isCancellation(c: GroupCase): boolean {
  return c.issueType === "cancelamento" && isPending(c);
}

/**
 * Casos com ameaça de chargeback que esperam o Emanuel. Depois de aprovados saem deste filtro (20/12/2026);
 * o sinal "Ameaça de chargeback" continua no caso, em qualquer outro filtro.
 */
export function isThreat(c: GroupCase): boolean {
  return !!c.threat && isPending(c);
}

/**
 * Casos escalados e ainda em aberto (30/12/2026): só o que ele escala no botão, e é ele que retira. O estado «escalar» que a
 * rotina grava não conta. Entram os casos da encomenda que esperam uma decisão, também enquanto falta conferir o que a Mia
 * escreveu, e o caso que escalou enquanto não decidir, mesmo que a rotina o tenha posto à espera. Decidido ou fechado, sai.
 */
export function isEscalated(c: GroupCase): boolean {
  return !!c.escalated && c.status !== "respondido" && c.status !== "resolvido" && (c.escalated.undecided || isPending(c) || groupOf(c) === "conferir");
}

/** A cor que o caso mostra: o que a rotina gravou como «escalar» precisa sempre de uma decisão, seja qual for a classificação. */
export function shownClass(c: { status: string; classification: CsClass }): CsClass {
  return c.status === "escalar" ? "vermelho" : c.classification;
}

/** Filtro «Precisa de decisão»: os pendentes que mostram essa etiqueta. Os escalados mostram a marca e têm lista própria. */
export function needsDecision(c: GroupCase & { classification: CsClass }): boolean {
  return isPending(c) && !c.escalated && shownClass(c) === "vermelho";
}
