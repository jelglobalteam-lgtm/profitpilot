import { addDays, formatDateInput, parseDateInput } from "@/lib/period";

/**
 * O Google soma uma venda ao dia do clique, mesmo que a compra seja dias depois. Medido na conta a 28/12/2026:
 * ainda chegam vendas depois dos 14 dias e quase todas chegam até aos 30. Os 30 dias vêm num só pedido.
 */
export const GOOGLE_CONVERSION_REFRESH_DAYS = 30;

/** Os últimos dias já terminados. Hoje fica de fora: é lido à parte, com o gasto. */
export function conversionRefreshRange(today: string, days = GOOGLE_CONVERSION_REFRESH_DAYS): { from: string; to: string } | null {
  const d = parseDateInput(today);
  if (!d) return null;
  return { from: formatDateInput(addDays(d, -days)), to: formatDateInput(addDays(d, -1)) };
}

export type CampaignDayConversions = { campaignId: string; dateKey: string; conversions: number; conversionValue: number };

export type ConversionPlan<T> = {
  updates: { row: T; conversions: number; conversionValue: number }[];
  /** Vendas do Google em dias de campanha sem linha gravada: não se criam aqui, porque ficavam sem gasto. */
  withoutRow: number;
};

const differs = (a: number, b: number) => Math.abs(a - b) > 1e-6;

/** Compara o que está gravado com o que o Google diz agora e devolve só as linhas que mudaram. */
export function planConversionUpdates<T extends CampaignDayConversions>(saved: T[], google: CampaignDayConversions[], allocationPct: number): ConversionPlan<T> {
  // Uma resposta vazia com vendas já gravadas é mais provável ser falha do que vendas anuladas.
  if (!google.length && saved.some((r) => r.conversions > 0)) {
    throw new Error("O Google respondeu sem vendas nenhumas: ficam as que já estavam gravadas.");
  }
  const alloc = allocationPct / 100;
  const key = (r: { campaignId: string; dateKey: string }) => `${r.dateKey}|${r.campaignId}`;
  const latest = new Map(google.map((r) => [key(r), r]));
  const known = new Set(saved.map(key));
  const updates: ConversionPlan<T>["updates"] = [];
  for (const row of saved) {
    // O Google não manda as linhas a zero: sem linha, o dia tem 0 vendas.
    const g = latest.get(key(row));
    const conversions = (g?.conversions ?? 0) * alloc;
    const conversionValue = (g?.conversionValue ?? 0) * alloc;
    if (differs(conversions, row.conversions) || differs(conversionValue, row.conversionValue)) updates.push({ row, conversions, conversionValue });
  }
  return { updates, withoutRow: google.filter((r) => r.conversions > 0 && !known.has(key(r))).length };
}
