import { STATE_INFO, modeWrites, type AgencyMode, type AgencyState } from "@/lib/agency/states";
import type { AgencyAction } from "@/lib/agency/rules-core";

/**
 * Última porta antes de alterar o Google. Diz porque não se pode, ou null. Volta a conferir tudo na hora: entre a
 * proposta e a execução podem ter mudado o estado da loja, os tetos ou a própria campanha.
 */
export type GateAction = Exclude<AgencyAction, "hold"> | "launch";

export type GateInput = {
  writesOn: boolean;
  mode: AgencyMode;
  state: AgencyState;
  suspended: boolean;
  breakeven: number | null;
  campaignCap: number | null;
  storeCap: number | null;
  action: GateAction;
  /** Pausa pedida pelo estado da loja. */
  byState: boolean;
  before: number | null;
  after: number | null;
  /** Dia da proposta e dia de hoje, na conta Google. */
  decidedOn: string;
  today: string;
  /** Aprovada pelo proprietário, com selo válido. */
  approved: boolean;
  /** Lido agora no Google. Num lançamento a campanha ainda não existe. */
  live: { status: string; budget: number | null; sharedBudget: boolean } | null;
  /** Soma dos orçamentos das outras campanhas ligadas, lida agora. */
  otherBudgets: number;
};

const same = (a: number | null, b: number | null) => a !== null && b !== null && Math.abs(a - b) < 0.005;

export function gate(g: GateInput): string | null {
  if (!g.writesOn) return "As alterações no Google estão desligadas na app.";
  if (!modeWrites(g.mode)) return "A loja não está em Aprovar nem em Automática.";
  if (g.suspended) return "A conta Google está suspensa.";
  // Uma campanha nova pede sempre o sim, mesmo em Automática.
  if ((g.mode === "approve" || g.action === "launch") && !g.approved) return "Falta o sim do proprietário.";
  if (g.decidedOn !== g.today) return "A proposta é de outro dia. Espere pela próxima.";

  const info = STATE_INFO[g.state];
  if (g.action === "raise" && !info.raise) return `A loja está em ${info.label}: não se sobem orçamentos.`;
  if (g.action === "launch" && !info.launch) return `A loja está em ${info.label}: não se lançam campanhas.`;
  if ((g.action === "resume" || g.action === "cut") && !info.judge) return `A loja está em ${info.label}.`;
  if (g.action === "pause" && !g.byState && !info.judge && !info.stopAll) return `A loja está em ${info.label}.`;
  if (g.action === "pause" && g.byState && !info.stopAll) return "A loja já não está em Pause nem em Kill.";

  if (g.action !== "launch") {
    if (!g.live) return "A campanha não foi encontrada no Google.";
    if (g.live.status !== (g.action === "resume" ? "PAUSED" : "ENABLED")) return "Alguém mudou o estado da campanha no Google depois da proposta.";
  }
  if (g.action === "pause") return null;

  if (g.after === null || !(g.after > 0)) return "Falta o orçamento.";
  if (g.action !== "launch" && !same(g.live!.budget, g.before)) return "Alguém mudou o orçamento no Google depois da proposta.";
  if ((g.action === "raise" || g.action === "cut") && g.live!.sharedBudget) return "O orçamento é partilhado com outra campanha.";
  if (g.action === "cut") return g.after < (g.before ?? 0) ? null : "Um corte tem de baixar o orçamento.";

  // Daqui para baixo gasta-se mais: os tetos são obrigatórios.
  if (!g.breakeven) return "Falta definir o ROAS mínimo da loja.";
  if (g.campaignCap === null || g.storeCap === null) return "Faltam os tetos diários de gasto.";
  if (g.after > g.campaignCap + 0.005) return "Passa o teto por campanha.";
  if (g.otherBudgets + g.after > g.storeCap + 0.005) return "Passa o teto diário da loja.";
  return null;
}
