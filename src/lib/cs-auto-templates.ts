import { AUTONOMY_THRESHOLD } from "@/lib/cs-template-count";

/**
 * Templates que podem sair sem aprovação. Só os que têm as verificações escritas em código: o visto da app não faz
 * sair um template que não esteja aqui, e a app não o mostra como ativo.
 */
export const AUTO_TEMPLATE_NUMBERS: readonly number[] = [1, 5, 7, 13, 18, 49];

/** O n.º 49, pedido da morada completa, já estava dispensado da aprovação (decisão do Emanuel, 15/12/2026). */
const NO_THRESHOLD: readonly number[] = [49];

/** ativo: sai mesmo sozinho. Os outros dizem porque não sai. */
export type TemplateAutoState = "ativo" | "desligado" | "faltam_aprovacoes" | "nao_preparado" | "sempre_manual";

export function templateAutoState(t: { number: number; autoSend: boolean; alwaysManual: boolean; approvedClean: number }): TemplateAutoState {
  if (t.alwaysManual) return "sempre_manual";
  if (!AUTO_TEMPLATE_NUMBERS.includes(t.number)) return "nao_preparado";
  if (t.approvedClean < AUTONOMY_THRESHOLD && !NO_THRESHOLD.includes(t.number)) return "faltam_aprovacoes";
  return t.autoSend ? "ativo" : "desligado";
}
