"use client";

import { useState } from "react";
import type { DashboardSummary } from "@/lib/metrics";
import { DashboardKpiSection } from "@/components/dashboard/dashboard-kpi-section";
import {
  ProfitChart,
  profitChartSingleDayHasContent,
} from "@/components/dashboard/profit-chart";
import { StoreDailyMetricsTable } from "@/components/dashboard/store-daily-metrics-table";
import { PageTabCard, PageTabs } from "@/components/page-tabs";

export function StoreMetricsView({
  data,
  storeId,
  orderedMetricIds,
}: {
  data: DashboardSummary;
  storeId: string;
  orderedMetricIds?: string[];
}) {
  const dashboard = data.storeDashboard;
  const [tab, setTab] = useState<"lucro" | "dias">("lucro");
  const showChart =
    data.profitChart.length !== 1 ||
    profitChartSingleDayHasContent(data.profitChart);

  return (
    <div className="space-y-5">
      <DashboardKpiSection
        kpis={data.kpis}
        extendedKpis={data.extendedKpis}
        funnelError={dashboard?.funnelError}
        sessionCountryLabel={dashboard?.sessionCountryLabel}
        variant="store"
        orderedMetricIds={orderedMetricIds}
      />

      <PageTabs
        tabs={[
          { id: "lucro", label: "Lucro por dia" },
          {
            id: "dias",
            label: "Métricas por dia",
            badge: (
              <span className="rounded-md border border-border px-1.5 py-0.5 text-xs font-medium text-muted-foreground">
                {data.dailyMetrics.length}
              </span>
            ),
          },
        ]}
        active={tab}
        onChange={(id) => setTab(id as "lucro" | "dias")}
        ariaLabel="Secções da dashboard"
      />

      {tab === "lucro" &&
        (showChart ? (
          <PageTabCard>
            <ProfitChart
              data={data.profitChart}
              title="Faturação / lucro por dia"
            />
          </PageTabCard>
        ) : (
          <PageTabCard>
            <p className="text-sm text-muted-foreground">
              Um só dia seleccionado — os totais estão nos KPIs acima. Abre
              «Métricas por dia» para o breakdown, ou alarga o período para ver o
              gráfico.
            </p>
          </PageTabCard>
        ))}

      {tab === "dias" && (
        <div className="overflow-hidden rounded-lg border border-border bg-surface">
          <div className="border-b border-border p-4 sm:p-5">
            <h2 className="text-lg font-semibold">Métricas por dia</h2>
            <p className="text-sm text-muted-foreground">
              <span className="hidden lg:inline">Passe o rato no Net Profit para ver como se chega ao lucro.</span>
              <span className="lg:hidden">Em cada dia, toque em «Como se chega ao lucro» para ver o detalhe.</span>
            </p>
          </div>
          <StoreDailyMetricsTable
            rows={data.dailyMetrics}
            storeUrl={data.scopeDomain}
            storeId={storeId}
          />
        </div>
      )}
    </div>
  );
}
