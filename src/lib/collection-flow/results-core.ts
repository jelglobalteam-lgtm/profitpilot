import { shiftDay } from "@/lib/agency/rules-core";

/** Contas dos resultados de uma coleção (sem servidor, para testar). */

export const CHECKPOINTS = [7, 14] as const;
export type Checkpoint = (typeof CHECKPOINTS)[number];
export const isCheckpoint = (v: unknown): v is Checkpoint => CHECKPOINTS.some((d) => d === v);
/** Dias a insistir quando falta um valor. Depois fica o que houver, marcado como em falta. */
const RETRY_DAYS = 3;

/** Conta a partir do dia de «Campaign live», no fuso da loja, e só com dias inteiros já fechados. */
export const windowOf = (liveDay: string, days: Checkpoint) => ({ from: liveDay, to: shiftDay(liveDay, days - 1) });
export const isDue = (liveDay: string, days: Checkpoint, today: string) => today > windowOf(liveDay, days).to;
const lastTry = (liveDay: string, days: Checkpoint, today: string) => today > shiftDay(windowOf(liveDay, days).to, RETRY_DAYS);

export const MISSING = {
  vendas: "as encomendas do período ainda não estão todas lidas",
  custo: "há peças vendidas sem custo",
  gasto: "não há campanha ligada à página da coleção",
  gasto_dias: "o gasto do período ainda não está todo lido",
  gasto_partilhado: "a campanha leva também a outras coleções",
} as const;
export type Missing = keyof typeof MISSING;

export type SalesReading = { units: number; revenue: number; /** Depois de custo, taxas de pagamento e taxa da UE, antes de anúncios. */ margin: number; missingCostUnits: number; complete: boolean };
export type SpendReading = { campaigns: number; spend: number; fee: number; shared: boolean; complete: boolean };
export type Result = { from: string; to: string; units: number | null; revenue: number | null; spend: number | null; profit: number | null; roas: number | null; missing: Missing[]; final: boolean; at: string };

const money = (n: number) => Math.round(n * 100) / 100;

/** Um valor que falta fica null e com o motivo. Nunca passa por zero. */
export function measure(liveDay: string, days: Checkpoint, today: string, sales: SalesReading | null, ads: SpendReading, at: Date): Result {
  const missing: Missing[] = [];
  if (!sales?.complete) missing.push("vendas");
  if (sales && sales.missingCostUnits > 0) missing.push("custo");
  if (!ads.campaigns) missing.push("gasto");
  else {
    if (ads.shared) missing.push("gasto_partilhado");
    if (!ads.complete) missing.push("gasto_dias");
  }
  const revenue = sales?.complete ? money(sales.revenue) : null;
  const spend = ads.campaigns && !ads.shared && ads.complete ? money(ads.spend + ads.fee) : null;
  return {
    ...windowOf(liveDay, days), units: sales?.complete ? sales.units : null, revenue, spend,
    profit: sales?.complete && sales.missingCostUnits === 0 && spend != null ? money(sales.margin - ads.spend - ads.fee) : null,
    roas: revenue != null && spend ? Math.round((revenue / spend) * 100) / 100 : null,
    missing, final: !missing.length || lastTry(liveDay, days, today), at: at.toISOString(),
  };
}

export type DayActivity = { approved: { by: string; title: string }[]; rejected: number; published: { by: string; title: string }[]; sent: { by: string; title: string }[] };

/** O que se aprovou, publicou e enviou num dia. Sem números do negócio. null quando não houve nada. */
export function activityText(a: DayActivity, link: string): string | null {
  const part = (label: string, rows: { by: string; title: string }[]) => {
    if (!rows.length) return [];
    const shown = rows.slice(0, 8).map((r) => `- ${r.title.replace(/\s+/g, " ").trim().slice(0, 80) || "(sem título)"} (${r.by || "?"})`);
    return [`${label}: ${rows.length}`, ...shown, ...(rows.length > 8 ? [`- e mais ${rows.length - 8}`] : [])];
  };
  const body = [...part("Aprovadas", a.approved), ...(a.rejected ? [`Rejeitadas: ${a.rejected}`] : []), ...part("Publicadas", a.published), ...part("Enviadas à agência", a.sent)];
  return body.length ? ["Coleções, resumo de ontem", ...body, link].join("\n") : null;
}
