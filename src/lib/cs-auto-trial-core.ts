import type { TemplateCountField } from "@/lib/cs-template-count";

/**
 * Ensaio do envio automático (pedido do Emanuel, 27/12/2026): em cada decisão na app regista-se se a resposta teria
 * saído sozinha e o que ele fez com ela. Nunca envia nada. Serve para decidir, com números, que templates se ligam.
 */

/** Onde a resposta teria ficado retida. Anotam-se todos os passos, para se ver que travões são excessivos. */
export type TrialStep = "caso" | "cliente" | "texto" | "encomenda" | "caixa";
export type TrialBlock = { step: TrialStep; why: string };

export const TRIAL_STEP_LABEL: Record<TrialStep, string> = {
  caso: "Caso",
  cliente: "O que o cliente escreveu",
  texto: "Texto da resposta",
  encomenda: "Encomenda",
  caixa: "Caixa de email",
};

/** Um motivo visto na base de dados: é sobre o que o cliente escreveu ou sobre o caso? */
export const caseStep = (why: string): TrialStep =>
  /^o último email do cliente fala|^o cliente (?!já escreveu)|^não é claro que o/.test(why) ? "cliente" : "caso";

/** O que ele fez: aprovou o texto como estava, o texto foi mudado (por ele, pelo Chefe ou depois de uma rejeição), rejeitou, ou não quis responder. */
export type TrialResult = "igual" | "mudou" | "rejeitou" | "sem_resposta";

export const TRIAL_RESULT_LABEL: Record<TrialResult, string> = {
  igual: "aprovada sem mudar",
  mudou: "mudada antes de aprovar",
  rejeitou: "rejeitada",
  sem_resposta: "sem resposta ao cliente",
};

export function trialResult(decision: string, counted: TemplateCountField | null): TrialResult {
  if (decision === "rejeitado") return "rejeitou";
  if (decision === "aprovado" || decision === "aprovado_com_edicao") return counted === "approvedClean" ? "igual" : "mudou";
  return "sem_resposta";
}

export type TrialRow = {
  templateNumber: number;
  orderNumber: string;
  decidedAt: Date;
  result: TrialResult;
  wouldSend: boolean;
  blocks: TrialBlock[];
};

export type TrialView = {
  /** Decisões registadas. */
  total: number;
  /** Teriam saído sozinhas e ele aprovou sem mudar. */
  sentSame: number;
  /** Teriam saído sozinhas e ele mudou, rejeitou ou não quis responder: os erros que o automático teria feito. */
  sentWrong: { orderNumber: string; result: TrialResult }[];
  /** Ficavam para aprovação e ele aprovou sem mudar. */
  heldSame: number;
  /** Ficavam para aprovação e ele mudou, rejeitou ou não quis responder: aqui o travão fez falta. */
  heldRight: number;
  /** Aprovadas sem mudar e retidas por um só passo, contadas por passo: os travões que podem ser excessivos. */
  onlyBlock: { step: TrialStep; count: number }[];
};

export function trialViews(rows: TrialRow[]): Map<number, TrialView> {
  const out = new Map<number, TrialView>();
  for (const r of rows) {
    const v = out.get(r.templateNumber) ?? { total: 0, sentSame: 0, sentWrong: [], heldSame: 0, heldRight: 0, onlyBlock: [] };
    out.set(r.templateNumber, v);
    v.total++;
    if (r.wouldSend) {
      if (r.result === "igual") v.sentSame++;
      else v.sentWrong.push({ orderNumber: r.orderNumber, result: r.result });
      continue;
    }
    if (r.result !== "igual") {
      v.heldRight++;
      continue;
    }
    v.heldSame++;
    const steps = new Set(r.blocks.map((b) => b.step));
    if (steps.size !== 1) continue;
    const [step] = steps;
    const found = v.onlyBlock.find((x) => x.step === step);
    if (found) found.count++;
    else v.onlyBlock.push({ step, count: 1 });
  }
  for (const v of out.values()) v.onlyBlock.sort((a, b) => b.count - a.count);
  return out;
}
