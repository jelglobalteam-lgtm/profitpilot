import { linkKind } from "@/lib/radar/core";

/** O que é preciso para decidir uma sugestão (sem base de dados, para se poder testar). */
export const REJECT_REASONS = { peca: "A peça não serve", preco: "Preço", epoca: "Fora de época", imagem: "Imagem fraca", ja_temos: "Já temos", outro: "Outro" } as const;
export type RejectReason = keyof typeof REJECT_REASONS;
export type ApproveMode = "refazer" | "tal_como_esta";

/** Ainda sem decisão: à espera, ou guardada para outra altura. */
export const OPEN_STATUSES = ["por_aprovar", "guardada"] as const;

/** «Menos de 40 dias» não inclui os 40. Sem data de início não se sabe a idade: fica de fora quando há filtro. */
export const youngerThan = <T extends { days: number }>(rows: readonly T[], days: number): T[] => (days ? rows.filter((r) => r.days > 0 && r.days < days) : [...rows]);

/** O lado menor abaixo disto fica fraco nos formatos maiores dos anúncios. */
const GOOD_SIDE = 1000;

export type Material = { storeLink: string; image: { width: number; height: number } | null };

export function approvalProblem(m: Material, mode: ApproveMode, confirmed: boolean): string | null {
  if (!m.image) return "Falta a imagem do anúncio.";
  if (!linkKind(m.storeLink)) return "Falta a ligação da loja. Tem de ser de uma coleção, de um produto ou de uma página.";
  if (mode === "tal_como_esta" && !confirmed) return "Confirme que quer usar a imagem de outra marca tal como está.";
  return null;
}

/** Aviso, não impede: a imagem serve sempre de referência. */
export function imageWarning(image: { width: number; height: number } | null): string | null {
  if (!image || !image.width || !image.height) return null;
  return Math.min(image.width, image.height) < GOOD_SIDE ? `A imagem tem ${image.width}×${image.height}. É pequena para alguns formatos dos anúncios.` : null;
}

export function rejectProblem(reason: string, note: string): string | null {
  if (!Object.hasOwn(REJECT_REASONS, reason)) return "Escolha o motivo.";
  return reason === "outro" && !note.trim() ? "Escreva o motivo." : null;
}
