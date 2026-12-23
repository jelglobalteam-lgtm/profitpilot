import type { BerAnalysisRow } from "@/lib/ber-analysis-core";

export const fmtRatio = (v: number | null) => (v == null ? "—" : v.toFixed(2).replace(".", ","));

export const fmtPct = (v: number | null, digits = 0) =>
  v == null ? "—" : `${v.toFixed(digits).replace(".", ",")}%`;

/** BER de um produto: sem custo não há número; com custo em falta, só se sabe que é maior. */
export function fmtRowBer(r: BerAnalysisRow, v: number | null): string {
  if (r.unitsMissingCost >= r.units) return "—";
  if (v == null) return "sem margem";
  return r.unitsMissingCost > 0 ? `> ${fmtRatio(v)}` : fmtRatio(v);
}
