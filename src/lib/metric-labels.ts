import { METRIC_CATALOG } from "@/lib/metric-panel";

/**
 * Nomes das métricas em português, só para mostrar. Os nomes internos (em inglês) continuam a ser as chaves
 * usadas no código e nas preferências do painel; aqui só se troca o que aparece no ecrã.
 */
const PT: Record<string, string> = {
  "Net Profit": "Lucro líquido",
  Revenue: "Faturação",
  Faturamento: "Faturação",
  "Ad Spend": "Gasto em anúncios",
  "Ad spend": "Gasto em anúncios",
  COGS: "Custo do produto",
  Refunds: "Reembolsos",
  AOV: "Valor médio por encomenda",
  "Margem contrib. %": "Margem de contribuição %",
  "ATC %": "Adições ao carrinho %",
  "CVR %": "Conversão %",
  Taxas: "Taxas",
  Envio: "Envio",
};

/** Siglas que ficam como estão, explicadas no «?». */
const EXTRA_HELP: Record<string, string> = {
  ROAS: "Faturação a dividir pelo gasto em anúncios. Ex.: 3 quer dizer 3 € vendidos por cada 1 € em anúncios.",
  BER: "ROAS mínimo para não perder dinheiro (ponto de equilíbrio).",
  POAS: "Lucro antes de anúncios a dividir pelo gasto em anúncios.",
  MER: "Faturação total a dividir pelo gasto total em anúncios, de todas as plataformas.",
  CPC: "Custo por clique nos anúncios.",
  CPM: "Custo por mil visualizações dos anúncios.",
  "CTR %": "Percentagem de quem vê o anúncio e clica.",
};

const DESCRIPTION = new Map(METRIC_CATALOG.map((m) => [m.label, m.description]));

export function metricLabel(label: string): string {
  return PT[label] ?? label;
}

export function metricHelp(label: string): string | null {
  return EXTRA_HELP[label] ?? DESCRIPTION.get(label) ?? null;
}
