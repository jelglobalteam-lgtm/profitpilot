"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, RefreshCw } from "lucide-react";
import { Sensitive } from "@/components/privacy-mode";
import { useFreshStoreData } from "@/hooks/use-fresh-store-data";
import { useWorkspace } from "@/components/workspace-context";
import { periodQueryFromSearchParams } from "@/lib/period";
import { cn, formatCurrency } from "@/lib/utils";
import type { StoreBerAnalysis } from "@/lib/ber-analysis";
import type { BerAnalysisRow } from "@/lib/ber-analysis-core";

type Tone = "cost" | "prime" | "real" | "listed" | "agency";

const TONE: Record<Tone, { cell: string; head: string; text: string; dot: string }> = {
  cost: {
    cell: "bg-muted/60",
    head: "bg-muted text-muted-foreground",
    text: "text-foreground",
    dot: "bg-muted-foreground",
  },
  prime: {
    cell: "bg-emerald-500/[0.07]",
    head: "bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
    text: "text-emerald-700 dark:text-emerald-300",
    dot: "bg-emerald-600 dark:bg-emerald-400",
  },
  real: {
    cell: "bg-sky-500/[0.07]",
    head: "bg-sky-500/15 text-sky-700 dark:text-sky-300",
    text: "text-sky-700 dark:text-sky-300",
    dot: "bg-sky-600 dark:bg-sky-400",
  },
  listed: {
    cell: "bg-amber-500/[0.08]",
    head: "bg-amber-500/15 text-amber-700 dark:text-amber-300",
    text: "text-amber-700 dark:text-amber-300",
    dot: "bg-amber-600 dark:bg-amber-400",
  },
  agency: {
    cell: "bg-violet-500/[0.07]",
    head: "bg-violet-500/15 text-violet-700 dark:text-violet-300",
    text: "text-violet-700 dark:text-violet-300",
    dot: "bg-violet-600 dark:bg-violet-400",
  },
};

async function fetchAnalysis(
  storeId: string,
  params: URLSearchParams,
): Promise<StoreBerAnalysis> {
  const q = new URLSearchParams(periodQueryFromSearchParams(params));
  q.set("store", storeId);
  const res = await fetch(`/api/products/ber-analysis?${q}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Falha ao carregar a análise BER.");
  return res.json();
}

const fmtRatio = (v: number | null) =>
  v == null ? "—" : v.toFixed(2).replace(".", ",");
const fmtPct = (v: number | null, digits = 0) =>
  v == null ? "—" : `${v.toFixed(digits).replace(".", ",")}%`;

function Dots({ tones }: { tones: Tone[] }) {
  return (
    <span className="mt-1 flex justify-end gap-1" aria-hidden="true">
      {tones.map((t) => (
        <span key={t} className={cn("h-2 w-2 rounded-full", TONE[t].dot)} />
      ))}
    </span>
  );
}

type Column = {
  label: string;
  tone: Tone;
  uses?: Tone[];
  value: (r: BerAnalysisRow) => string;
  total: string;
  source: string;
  strong?: boolean;
};

function Kpi({
  label,
  value,
  hint,
  tone = "neutral",
}: {
  label: string;
  value: string;
  hint: string;
  tone?: "neutral" | "positive" | "negative";
}) {
  return (
    <div
      className={cn(
        "min-w-0 rounded-lg border border-border bg-surface p-4",
        tone === "positive" && "border-positive/30",
        tone === "negative" && "border-negative/30",
      )}
    >
      <p
        className={cn(
          "truncate text-[13px] font-medium text-muted-foreground",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-negative",
        )}
      >
        {label}
      </p>
      <Sensitive
        className={cn(
          "mt-1 block truncate text-2xl font-semibold tabular-nums",
          tone === "positive" && "text-positive",
          tone === "negative" && "text-negative",
        )}
      >
        {value}
      </Sensitive>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

export function BerAnalysisClient({ storeId }: { storeId: string }) {
  const { workspaceId } = useWorkspace();
  const searchParams = useSearchParams();
  const periodKey = periodQueryFromSearchParams(searchParams);

  const { data, isError, isLoading, refetch } = useQuery({
    queryKey: ["ber-analysis", workspaceId, storeId, periodKey],
    queryFn: () => fetchAnalysis(storeId, searchParams),
    staleTime: 30_000,
    refetchInterval: 60_000,
  });
  const fresh = useFreshStoreData({
    storeId,
    lastSyncAt: data?.lastSyncAt,
    adsUrl: "/api/products/ber-analysis",
    onFresh: () => refetch(),
  });

  if (isLoading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-14 w-72 animate-pulse rounded-lg bg-muted" />
        <div className="grid grid-cols-2 gap-4 lg:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg bg-muted" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-lg border border-border bg-muted" />
      </div>
    );
  }

  if (isError || !data) {
    return (
      <p className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
        Não foi possível carregar a análise BER.
      </p>
    );
  }

  const t = data.totals;
  const money = (v: number) => formatCurrency(v, data.currency);
  const hasAds = t.adSpend != null;

  const columns: Column[] = [
    {
      label: "Custo produto",
      tone: "cost",
      uses: ["prime", "real", "listed", "agency"],
      value: (r) => money(r.unitCost),
      total: money(t.productCost),
      source: "Fornecedor (COGS)",
    },
    {
      label: "Taxa UE no preço",
      tone: "cost",
      uses: ["prime", "listed"],
      value: (r) => money(r.unitRuleEuFee),
      total: money(t.ruleEuFees),
      source: "5 € por artigo",
    },
    {
      label: "Taxa UE paga",
      tone: "cost",
      uses: ["real", "agency"],
      value: (r) => money(r.unitEuFee),
      total: money(t.euFees),
      source: "5 € por encomenda",
    },
    {
      label: "Preço anunciado",
      tone: "prime",
      uses: ["prime", "listed"],
      value: (r) => money(r.primeUe.price),
      total: money(t.currentListRevenue),
      source: "Shopify (atual)",
    },
    {
      label: "Margem un.",
      tone: "prime",
      uses: ["prime"],
      value: (r) => money(r.primeUe.margin),
      total: money(t.primeUeMargin),
      source: "Cálculo",
    },
    {
      label: "BER Prime + UE",
      tone: "prime",
      value: (r) => fmtRatio(r.primeUe.ber),
      total: fmtRatio(t.berPrimeUe),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Preço médio pago",
      tone: "real",
      uses: ["real", "agency"],
      value: (r) => money(r.real.price),
      total: money(t.revenue),
      source: "Shopify",
    },
    {
      label: "Taxas pagamento",
      tone: "real",
      uses: ["real", "agency"],
      value: (r) => money(r.real.fees),
      total: money(t.paymentFees),
      source: "Shopify Payments",
    },
    {
      label: "Margem un.",
      tone: "real",
      uses: ["real"],
      value: (r) => money(r.real.margin),
      total: money(t.grossMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "real",
      value: (r) => fmtPct(r.real.marginPct),
      total: fmtPct(t.grossMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER real",
      tone: "real",
      value: (r) => fmtRatio(r.real.ber),
      total: fmtRatio(t.berReal),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Taxas pagamento",
      tone: "listed",
      uses: ["listed"],
      value: (r) => money(r.listed.fees),
      total: money(t.listedFees),
      source: "% do produto",
    },
    {
      label: "Margem un.",
      tone: "listed",
      uses: ["listed"],
      value: (r) => money(r.listed.margin),
      total: money(t.listedMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "listed",
      value: (r) => fmtPct(r.listed.marginPct),
      total: fmtPct(t.listedMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER anunciado",
      tone: "listed",
      value: (r) => fmtRatio(r.listed.ber),
      total: fmtRatio(t.berListed),
      source: "Cálculo",
      strong: true,
    },
    {
      label: "Comissão agência",
      tone: "agency",
      uses: ["agency"],
      value: (r) => money(r.realWithAgency.agencyFee),
      total: money(t.agencyFee),
      source: "Anúncios (fee)",
    },
    {
      label: "Margem un.",
      tone: "agency",
      uses: ["agency"],
      value: (r) => money(r.realWithAgency.margin),
      total: money(t.realWithAgencyMargin),
      source: "Cálculo",
    },
    {
      label: "Margem %",
      tone: "agency",
      value: (r) => fmtPct(r.realWithAgency.marginPct),
      total: fmtPct(t.realWithAgencyMarginPct, 1),
      source: "Cálculo",
    },
    {
      label: "BER real + agência",
      tone: "agency",
      value: (r) => fmtRatio(r.realWithAgency.ber),
      total: fmtRatio(t.berRealWithAgency),
      source: "Cálculo",
      strong: true,
    },
  ];

  const groups: { tone: Tone; label: string }[] = [
    { tone: "cost", label: "Custos" },
    { tone: "prime", label: "BER só produto + taxa UE" },
    { tone: "real", label: "BER real · preço pago" },
    { tone: "listed", label: "BER anunciado · preço atual" },
    { tone: "agency", label: "BER real + comissão agência" },
  ];
  const span = (tone: Tone) => columns.filter((c) => c.tone === tone).length;

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link
            href={`/produtos?store=${encodeURIComponent(storeId)}`}
            className="mb-1 inline-flex items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            Produtos
          </Link>
          <h1 className="text-2xl font-semibold tracking-tight">
            Análise BER ·{" "}
            <Sensitive as="span">{data.storeName || "Loja"}</Sensitive>
          </h1>
          <p className="text-sm text-muted-foreground">
            {data.periodLabel} · {t.orders} encomendas, {t.units} unidades
          </p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
        <Kpi label="Faturação" value={money(t.revenue)} hint="Shopify, já com descontos" />
        <Kpi label="COGS" value={money(t.productCost)} hint="Custo do fornecedor" />
        <Kpi
          label="BER médio produto + UE"
          value={fmtRatio(t.berPrimeUe)}
          hint="Sobre o preço anunciado"
        />
        <Kpi
          label="ROAS real"
          value={fmtRatio(t.roas)}
          hint={hasAds ? "Faturação ÷ gasto em anúncios" : "Sem gasto registado"}
        />
        <Kpi
          label="ROAS mínimo para lucro"
          value={fmtRatio(t.roasBreakEven)}
          hint="BER real × (1 + comissão)"
          tone="positive"
        />
        <Kpi
          label={t.result < 0 ? "Prejuízo" : "Lucro"}
          value={money(t.result)}
          hint="Após produto, taxa UE, taxas, anúncios e comissão"
          tone={t.result < 0 ? "negative" : "positive"}
        />
      </div>

      {(!data.costsByProductAvailable ||
        data.unitsMissingCost > 0 ||
        data.daysWithoutAdSpend > 0) && (
        <div className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
          {!data.costsByProductAvailable && (
            <p>
              Esta loja usa COGS por encomenda ou por dia: não há custo por
              produto e os BER por produto ficam incompletos.
            </p>
          )}
          {data.unitsMissingCost > 0 && (
            <p>
              {data.unitsMissingCost} unidades sem custo de produto definido — o
              BER desses produtos fica abaixo do real.
            </p>
          )}
          {data.daysWithoutAdSpend > 0 && (
            <p>
              {data.daysWithoutAdSpend} de {data.dayCount} dias sem gasto em
              anúncios registado — ROAS e resultado podem estar errados.
            </p>
          )}
        </div>
      )}

      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        {data.rows.length === 0 ? (
          <p className="px-5 py-8 text-center text-sm text-muted-foreground">
            Sem vendas no período.
          </p>
        ) : (
          <table className="w-full min-w-[1800px] border-separate border-spacing-0 text-sm">
            <thead>
              <tr>
                <th className="sticky left-0 z-10 bg-surface" colSpan={2} />
                {groups.map((g) => (
                  <th
                    key={g.tone}
                    colSpan={span(g.tone)}
                    className={cn(
                      "border-l-4 border-surface px-3 py-2 text-center text-xs font-semibold",
                      TONE[g.tone].head,
                    )}
                  >
                    {g.label}
                  </th>
                ))}
              </tr>
              <tr className="text-xs font-medium text-muted-foreground">
                <th className="sticky left-0 z-10 border-b border-border bg-surface px-4 py-2 text-left">
                  Produto
                </th>
                <th className="border-b border-border px-3 py-2 text-right">Un.</th>
                {columns.map((c, i) => (
                  <th
                    key={`${c.tone}-${i}`}
                    className={cn(
                      "whitespace-nowrap border-b border-border px-3 py-2 text-right align-bottom",
                      TONE[c.tone].cell,
                    )}
                  >
                    {c.label}
                    {c.uses && <Dots tones={c.uses} />}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.key} className="hover:bg-muted">
                  <td className="sticky left-0 z-10 max-w-[260px] truncate border-b border-border bg-surface px-4 py-2 font-medium">
                    <Sensitive>{r.title}</Sensitive>
                  </td>
                  <td className="border-b border-border px-3 py-2 text-right tabular-nums">
                    {r.units}
                  </td>
                  {columns.map((c, i) => (
                    <td
                      key={`${c.tone}-${i}`}
                      className={cn(
                        "whitespace-nowrap border-b border-border px-3 py-2 text-right tabular-nums",
                        TONE[c.tone].cell,
                        c.strong && cn("font-semibold", TONE[c.tone].text),
                      )}
                    >
                      <Sensitive>{c.value(r)}</Sensitive>
                    </td>
                  ))}
                </tr>
              ))}
              <tr className="font-semibold">
                <td className="sticky left-0 z-10 border-b border-border bg-surface px-4 py-2">
                  Total
                </td>
                <td className="border-b border-border px-3 py-2 text-right tabular-nums">
                  {t.units}
                </td>
                {columns.map((c, i) => (
                  <td
                    key={`${c.tone}-${i}`}
                    className={cn(
                      "whitespace-nowrap border-b border-border px-3 py-2 text-right tabular-nums",
                      TONE[c.tone].cell,
                      c.strong && TONE[c.tone].text,
                    )}
                  >
                    <Sensitive>{c.total}</Sensitive>
                  </td>
                ))}
              </tr>
              <tr className="text-xs text-muted-foreground">
                <td className="sticky left-0 z-10 bg-surface px-4 py-2">Fonte</td>
                <td className="px-3 py-2 text-right">Shopify</td>
                {columns.map((c, i) => (
                  <td
                    key={`${c.tone}-${i}`}
                    className={cn("whitespace-nowrap px-3 py-2 text-right", TONE[c.tone].cell)}
                  >
                    {c.source}
                  </td>
                ))}
              </tr>
            </tbody>
          </table>
        )}
      </div>

      <div className="space-y-1.5 text-xs text-muted-foreground">
        {(
          [
            ["prime", "BER Prime + UE", "Preço anunciado ÷ (preço anunciado − custo − taxa UE)"],
            ["real", "BER real", "Preço pago ÷ (preço pago − custo − taxa UE − taxas pagamento)"],
            ["listed", "BER anunciado", "Preço anunciado ÷ (preço anunciado − custo − taxa UE − taxas pagamento)"],
            ["agency", "BER real + agência", "Preço pago ÷ (preço pago − custo − taxa UE − taxas − comissão agência)"],
          ] as [Tone, string, string][]
        ).map(([tone, name, formula]) => (
          <p key={tone} className="flex flex-wrap items-center gap-2">
            <span className={cn("rounded-md px-2 py-0.5 font-semibold", TONE[tone].head)}>
              {name}
            </span>
            = {formula}
          </p>
        ))}
        <p>
          Os pontos em cada coluna indicam em que BER esse valor entra. Preço
          pago já inclui descontos. Taxas de pagamento e comissão de agência
          repartidas pela faturação de cada produto; taxa UE do dia repartida
          pelas unidades. Nos BER de preço a taxa UE conta inteira em cada artigo,
          porque a encomenda pode ter só esse. ROAS mínimo para lucro = BER real × (1 + comissão ÷
          gasto em anúncios).
        </p>
      </div>
    </div>
  );
}
