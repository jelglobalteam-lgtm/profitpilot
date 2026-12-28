import { cents } from "@/lib/agency/rules-core";

/** Contas do ecrã Performance: totais, comparação com o período anterior, série diária, quota por campanha e por loja. */
export type AdRow = {
  campaignId: string;
  campaignName: string;
  status: string;
  dateKey: string;
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  value: number;
};

export type AdTotals = {
  spend: number;
  impressions: number;
  clicks: number;
  conversions: number;
  value: number;
  /** ROAS que o Google atribui aos anúncios. */
  roas: number | null;
  ctr: number | null;
  cpc: number | null;
  cpa: number | null;
  convRate: number | null;
};

const div = (a: number, b: number) => (b > 0 ? a / b : null);
const pct = (a: number, b: number) => (b > 0 ? (a / b) * 100 : null);

export function adTotals(rows: Pick<AdRow, "spend" | "impressions" | "clicks" | "conversions" | "value">[]): AdTotals {
  const t = { spend: 0, impressions: 0, clicks: 0, conversions: 0, value: 0 };
  for (const r of rows) {
    t.spend += r.spend;
    t.impressions += r.impressions;
    t.clicks += r.clicks;
    t.conversions += r.conversions;
    t.value += r.value;
  }
  return {
    ...t,
    roas: div(t.value, t.spend),
    ctr: pct(t.clicks, t.impressions),
    cpc: div(t.spend, t.clicks),
    cpa: div(t.spend, t.conversions),
    convRate: pct(t.conversions, t.clicks),
  };
}

/** Variação em %. null quando antes não havia nada com que comparar. */
export function change(now: number | null, before: number | null): number | null {
  return now === null || !before ? null : ((now - before) / before) * 100;
}

export const METRICS = ["storeRoas", "spend", "impressions", "clicks", "conversions", "ctr", "cpc", "cpa"] as const;
export type Metric = (typeof METRICS)[number];
export type SeriesPoint = { dateKey: string; revenue: number } & Record<Metric, number | null>;

export function dailySeries(keys: string[], rows: AdRow[], revenue: Map<string, number>): SeriesPoint[] {
  const days = new Map<string, AdRow[]>();
  for (const r of rows) {
    const list = days.get(r.dateKey);
    if (list) list.push(r);
    else days.set(r.dateKey, [r]);
  }
  return keys.map((dateKey) => {
    const t = adTotals(days.get(dateKey) ?? []);
    const v = revenue.get(dateKey) ?? 0;
    return { dateKey, revenue: cents(v), storeRoas: div(v, t.spend), spend: cents(t.spend), impressions: t.impressions, clicks: t.clicks, conversions: t.conversions, ctr: t.ctr, cpc: t.cpc, cpa: t.cpa };
  });
}

export type CampaignLine = AdTotals & { id: string; name: string; active: boolean; share: number };

const isOn = (status: string) => /^(ENABLED|ACTIVE|ENABLE)$/i.test(status.trim());
/** Nome inventado pela sincronização quando o Google não devolve o da campanha. */
const isPlaceholder = (name: string) => !name.trim() || /^Campanha \d+$/.test(name.trim());

/** Uma linha por campanha, com o último nome e o último estado conhecidos. Campanhas sem nenhum movimento não aparecem. */
export function campaignLines(rows: AdRow[]): CampaignLine[] {
  const by = new Map<string, AdRow[]>();
  for (const r of rows) by.set(r.campaignId, [...(by.get(r.campaignId) ?? []), r]);
  const total = adTotals(rows).spend;
  const out: CampaignLine[] = [];
  for (const [id, list] of by) {
    const t = adTotals(list);
    if (!t.spend && !t.impressions && !t.conversions) continue;
    const latest = [...list].sort((a, b) => b.dateKey.localeCompare(a.dateKey));
    // O estado de um dia sem movimento não é de confiar: a sincronização repõe campanhas paradas como ligadas.
    const moved = latest.find((r) => r.spend > 0 || r.impressions > 0) ?? latest[0];
    out.push({
      ...t,
      id,
      name: latest.find((r) => !isPlaceholder(r.campaignName))?.campaignName.trim() ?? `Campanha ${id}`,
      active: isOn(moved.status) && isOn(latest[0].status),
      share: total > 0 ? (t.spend / total) * 100 : 0,
    });
  }
  return out.sort((a, b) => b.spend - a.spend);
}

/** Posição do ponteiro (0 a 100): o mínimo da loja fica ao meio e o dobro no fim. */
export function gaugePosition(roas: number | null, breakeven: number | null): number | null {
  if (roas === null || !breakeven) return null;
  return Math.max(0, Math.min(100, (roas / (breakeven * 2)) * 100));
}
