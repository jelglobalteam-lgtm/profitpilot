"use client";

import { useState } from "react";
import Link from "next/link";
import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ChevronDown, RefreshCw } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { Sensitive } from "@/components/privacy-mode";
import { useWorkspace } from "@/components/workspace-context";
import { useFreshStoreData } from "@/hooks/use-fresh-store-data";
import { periodQueryFromSearchParams } from "@/lib/period";
import { cn, formatCurrency } from "@/lib/utils";
import type { StoreBerAnalysis } from "@/lib/ber-analysis";
import type { BerAnalysisRow } from "@/lib/ber-analysis-core";
import { BerDetailTable } from "./ber-detail-table";
import { BerProductDetail } from "./ber-product-detail";
import { fmtPct, fmtRatio, fmtRowBer } from "./ber-format";

async function fetchAnalysis(storeId: string, periodKey: string): Promise<StoreBerAnalysis> {
  const q = new URLSearchParams(periodKey);
  q.set("store", storeId);
  const res = await fetch(`/api/products/ber-analysis?${q}`, { cache: "no-store" });
  if (!res.ok) throw new Error("Falha ao carregar a análise BER.");
  return res.json();
}

const readTime = (iso: string | null) =>
  iso
    ? new Date(iso).toLocaleString("pt-PT", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" })
    : "nunca";

const count = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

function Kpi({
  label,
  value,
  hint,
  help,
  tone,
}: {
  label: string;
  value: string;
  hint: string;
  help?: string;
  tone?: "positive" | "negative";
}) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-surface p-4">
      <p className="text-[13px] font-medium text-muted-foreground">
        {label}
        {help && <HelpTip label={label}>{help}</HelpTip>}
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

type SortKey = "units" | "roas";

/** Do mais difícil de rentabilizar para o mais fácil; sem margem primeiro, sem custo no fim. */
function difficulty(r: BerAnalysisRow): number {
  if (r.roasBreakEven != null) return r.roasBreakEven;
  return r.unitsMissingCost >= r.units ? -1 : Infinity;
}

export function BerAnalysisClient({ storeId }: { storeId: string }) {
  const { workspaceId } = useWorkspace();
  const periodKey = periodQueryFromSearchParams(useSearchParams());
  const [sort, setSort] = useState<SortKey>("units");
  const [detail, setDetail] = useState(false);
  const [open, setOpen] = useState<BerAnalysisRow | null>(null);

  const { data, isError, refetch } = useQuery({
    queryKey: ["ber-analysis", workspaceId, storeId, periodKey],
    queryFn: () => fetchAnalysis(storeId, periodKey),
    staleTime: 30_000,
    placeholderData: keepPreviousData,
  });
  const fresh = useFreshStoreData({
    storeId,
    adsUrl: "/api/products/ber-analysis",
    orders: data && { live: data.ordersLive, readAt: data.ordersReadAt },
    onFresh: () => refetch(),
  });

  if (!data) {
    if (isError) {
      return (
        <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
          Não foi possível carregar a análise BER.
        </p>
      );
    }
    return (
      <div className="space-y-4">
        <div className="h-14 w-72 max-w-full animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
        <div className="grid grid-cols-2 gap-4 md:grid-cols-3 xl:grid-cols-6">
          {Array.from({ length: 6 }).map((_, i) => (
            <div key={i} className="h-24 animate-pulse rounded-lg bg-muted motion-reduce:animate-none" />
          ))}
        </div>
        <div className="h-72 animate-pulse rounded-lg border border-border bg-muted motion-reduce:animate-none" />
      </div>
    );
  }

  const t = data.totals;
  const money = (v: number) => formatCurrency(v, data.currency);
  const rows =
    sort === "units" ? data.rows : [...data.rows].sort((a, b) => difficulty(b) - difficulty(a));
  // Sem o gasto de hoje, o ROAS e o lucro contam só até ontem: com as vendas de hoje seriam falsos.
  const ads = data.yesterdayAdsPartial ? null : data.todayAdsMissing ? data.untilYesterday : t;
  const roas = ads?.roas ?? null;
  const minRoas = ads?.roasBreakEven ?? null;
  const belowMin = roas != null && minRoas != null && roas < minRoas;
  const resultUnknown = !ads || (roas == null && data.daysWithoutAdSpend > 0);
  const upTo = data.todayAdsMissing && ads ? "Só até ontem. " : "";
  const totalBer = (v: number | null, missing = t.unitsMissingCost) => (v != null && missing > 0 ? `> ${fmtRatio(v)}` : fmtRatio(v));
  const notices = [
    data.adsReadFailing &&
      "A leitura automática dos anúncios está a falhar. Ver a ligação da conta em Anúncios.",
    data.daysWithoutAdSpend > 0 &&
      `${count(data.daysWithoutAdSpend, "dia", "dias")} sem gasto em anúncios registado. O ROAS e o lucro podem estar errados.`,
    !data.costsByProductAvailable &&
      "Esta loja regista o custo por encomenda ou por dia. Sem custo por produto, o BER de cada um fica incompleto.",
    data.costsByProductAvailable &&
      t.unitsMissingCost > 0 &&
      `${count(t.unitsMissingCost, "artigo vendido ainda sem custo", "artigos vendidos ainda sem custo")}. O BER verdadeiro é mais alto e o lucro mais baixo do que os totais mostram.`,
    data.correctedCurrency &&
      `A loja vende em ${data.correctedCurrency}, mas está guardada na app com outra moeda. Aqui as vendas já estão convertidas pela moeda certa; no Dashboard ainda não.`,
    data.failedUpsells.units > 0 &&
      `${count(data.failedUpsells.units, "artigo saiu", "artigos saíram")} de ${count(data.failedUpsells.orders, "encomenda", "encomendas")} sem reembolso (${money(data.failedUpsells.value)}): costuma ser uma venda extra cuja cobrança falhou. Não contam nestes números.`,
  ].filter((n): n is string => Boolean(n));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <Link
            href={`/produtos?store=${encodeURIComponent(storeId)}`}
            className="mb-1 inline-flex min-h-10 items-center gap-1 text-sm text-muted-foreground hover:text-foreground"
          >
            <ArrowLeft className="h-4 w-4" />
            Produtos
          </Link>
          <h1 className="text-balance text-2xl font-semibold tracking-tight">
            Análise BER · <Sensitive as="span">{data.storeName || "Loja"}</Sensitive>
          </h1>
          <p className="text-sm text-muted-foreground">
            {data.periodLabel} · {count(t.orders, "encomenda", "encomendas")}, {count(t.units, "artigo", "artigos")}
          </p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Encomendas: {data.ordersLive ? "chegam em direto" : `lidas a ${readTime(data.ordersReadAt)}`} · Anúncios:{" "}
            {data.adsReadAt ? `${data.adsReadFailing ? "última tentativa a" : "lidos a"} ${readTime(data.adsReadAt)}` : "sem conta ligada"}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href={`/produtos/ber/precos?store=${encodeURIComponent(storeId)}${periodKey ? `&${periodKey}` : ""}`}
            className="inline-flex min-h-10 items-center rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
          >
            Preços pela regra
          </Link>
          <button
            type="button"
            onClick={fresh.refresh}
            disabled={fresh.refreshing}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
          >
            <RefreshCw className={cn("h-4 w-4", fresh.refreshing && "animate-spin motion-reduce:animate-none")} />
            {fresh.refreshing ? "A atualizar…" : "Atualizar agora"}
          </button>
        </div>
      </div>

      {fresh.error && (
        <p role="alert" className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
          {fresh.error}
        </p>
      )}

      {(data.todayAdsMissing || data.yesterdayAdsPartial) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm">
          <p className="min-w-0 flex-1 basis-60 text-warning">
            <span className="font-semibold">
              {data.yesterdayAdsPartial ? "Falta acabar de ler o gasto em anúncios de ontem." : "Falta o gasto em anúncios de hoje, até esta hora."}
            </span>{" "}
            {data.yesterdayAdsPartial
              ? "Até lá não se mostra o ROAS nem o lucro."
              : data.untilYesterday
                ? "O ROAS e o lucro contam só até ontem; os outros números já têm as vendas de hoje."
                : "Por isso não se mostra o ROAS nem o lucro de hoje."}{" "}
            Os anúncios leem-se sozinhos uma vez por dia, à 1:00.
          </p>
          <button
            type="button"
            onClick={fresh.refresh}
            disabled={fresh.refreshing}
            className="inline-flex min-h-10 items-center gap-2 rounded-lg border border-border bg-surface px-3 font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-60"
          >
            <RefreshCw className={cn("h-4 w-4", fresh.refreshing && "animate-spin motion-reduce:animate-none")} />
            {fresh.refreshing ? "A atualizar…" : "Atualizar agora"}
          </button>
        </div>
      )}

      {notices.length > 0 && (
        <ul className="space-y-1 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2 text-sm text-warning">
          {notices.map((n) => (
            <li key={n}>{n}</li>
          ))}
        </ul>
      )}

      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 md:gap-4 xl:grid-cols-6">
        <Kpi
          label="ROAS real"
          value={ads ? fmtRatio(roas) : "por saber"}
          hint={!ads ? "Falta o gasto em anúncios" : roas != null ? `${upTo}Faturação ÷ anúncios` : "Sem gasto registado"}
          tone={roas == null || minRoas == null ? undefined : belowMin ? "negative" : "positive"}
        />
        <Kpi
          label="ROAS mínimo"
          value={ads ? totalBer(minRoas, ads.unitsMissingCost) : totalBer(t.roasBreakEven)}
          hint={`${upTo}Para começar a dar lucro`}
          help="Já conta o custo dos produtos, a taxa da UE, as taxas de pagamento, os descontos, os reembolsos feitos até agora e a comissão da agência. Não conta Shopify, aplicações, chargebacks, reenvios nem a taxa de pacotes extra: para pagar também isso, o ROAS tem de ficar acima deste número."
        />
        <Kpi
          label={ads && ads.result < 0 && !resultUnknown ? "Prejuízo" : "Lucro"}
          value={resultUnknown || !ads ? "por saber" : money(ads.result)}
          hint={resultUnknown ? "Falta o gasto em anúncios" : `${upTo}Sem Shopify e outros custos`}
          help="Faturação, já sem reembolsos, menos custo dos produtos, taxa da UE, taxas de pagamento, anúncios e comissão da agência. Não desconta Shopify, aplicações, chargebacks, reenvios nem a taxa de pacotes extra."
          tone={resultUnknown || !ads ? undefined : ads.result < 0 ? "negative" : "positive"}
        />
        <Kpi label="BER real" value={totalBer(t.berReal)} hint="Com o preço pago e as taxas" />
        <Kpi label="Faturação" value={money(t.revenue)} hint="Já com descontos e reembolsos" />
        <Kpi label="Custo dos produtos" value={money(t.productCost)} hint={`Mais ${money(t.euFees)} de taxa da UE`} />
      </div>

      {rows.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface px-5 py-8 text-center text-sm text-muted-foreground">
          Sem vendas neste período.
        </p>
      ) : (
        <>
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm text-muted-foreground">Ordenar:</span>
            {(
              [
                ["units", "Mais vendidos"],
                ["roas", "Mais difíceis de dar lucro"],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                aria-pressed={sort === key}
                onClick={() => setSort(key)}
                className={cn(
                  "min-h-10 rounded-full border border-border px-3 text-sm focus-visible:outline-2 focus-visible:outline-accent",
                  sort === key ? "bg-accent text-accent-foreground" : "bg-surface hover:bg-muted",
                )}
              >
                {label}
              </button>
            ))}
          </div>

          <ProductCards rows={rows} storeRoas={roas} money={money} onOpen={setOpen} />
          <ProductTable rows={rows} storeRoas={roas} money={money} onOpen={setOpen} />

          <p className="text-xs text-muted-foreground">
            A vermelho, os produtos cujo ROAS mínimo é mais alto do que o ROAS da loja neste período. É uma
            comparação com a loja inteira{upTo && ", até ontem"}: a app não sabe quanto se gastou em anúncios por produto.
          </p>

          <div className="hidden md:block">
            <button
              type="button"
              aria-expanded={detail}
              onClick={() => setDetail((v) => !v)}
              className="inline-flex min-h-10 items-center gap-1 rounded text-sm font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-accent"
            >
              <ChevronDown className={cn("h-4 w-4 transition-transform", detail && "rotate-180")} />
              {detail ? "Esconder as contas completas" : "Ver as contas completas"}
            </button>
            {detail && <BerDetailTable data={data} rows={rows} />}
          </div>
        </>
      )}

      {open && <BerProductDetail storeId={storeId} periodKey={periodKey} row={open} onClose={() => setOpen(null)} />}
    </div>
  );
}

type ListProps = {
  rows: BerAnalysisRow[];
  storeRoas: number | null;
  money: (v: number) => string;
  onOpen: (row: BerAnalysisRow) => void;
};

function minTone(r: BerAnalysisRow, storeRoas: number | null) {
  const noMargin = r.roasBreakEven == null && r.unitsMissingCost < r.units;
  const above = r.roasBreakEven != null && storeRoas != null && storeRoas < r.roasBreakEven;
  return noMargin || above ? "text-negative" : undefined;
}

function MissingCost({ row }: { row: BerAnalysisRow }) {
  if (row.unitsMissingCost <= 0) return null;
  return (
    <span className="block text-xs font-normal text-warning">
      {row.unitsMissingCost >= row.units
        ? "Ainda sem custo do fornecedor"
        : `Falta o custo de ${row.unitsMissingCost} de ${row.units}`}
    </span>
  );
}

function ProductCards({ rows, storeRoas, money, onOpen }: ListProps) {
  return (
    <ul className="space-y-2 md:hidden">
      {rows.map((r) => (
        <li key={r.key} className="rounded-xl border border-border bg-surface">
          <details className="group">
            <summary className="cursor-pointer list-none rounded-xl p-4 focus-visible:outline-2 focus-visible:outline-accent [&::-webkit-details-marker]:hidden">
              <span className="flex items-start justify-between gap-2">
                <span className="min-w-0 text-sm font-medium">
                  <Sensitive>{r.title}</Sensitive>
                  <MissingCost row={r} />
                </span>
                <ChevronDown className="h-5 w-5 shrink-0 text-muted-foreground transition-transform group-open:rotate-180" />
              </span>
              <span className="mt-3 grid grid-cols-3 gap-2 text-xs text-muted-foreground">
                <span>
                  Vendidos
                  <span className="block text-base font-semibold tabular-nums text-foreground">{r.units}</span>
                </span>
                <span>
                  BER real
                  <Sensitive className="block text-base font-semibold tabular-nums text-foreground">
                    {fmtRowBer(r, r.real.ber)}
                  </Sensitive>
                </span>
                <span>
                  ROAS mínimo
                  <Sensitive
                    className={cn(
                      "block text-base font-semibold tabular-nums text-foreground",
                      minTone(r, storeRoas),
                    )}
                  >
                    {fmtRowBer(r, r.roasBreakEven)}
                  </Sensitive>
                </span>
              </span>
            </summary>
            <dl className="space-y-1.5 border-t border-border px-4 py-3 text-sm">
              {(
                [
                  ["Preço médio pago", money(r.real.price)],
                  ["Custo do produto", r.unitsMissingCost >= r.units ? "por saber" : `− ${money(r.unitCost)}`],
                  ["Taxa da UE, repartida pela encomenda", `− ${money(r.unitEuFee)}`],
                  ["Taxas de pagamento", `− ${money(r.real.fees)}`],
                  [
                    "Margem, antes de anúncios e agência",
                    r.unitsMissingCost > 0 ? "por saber" : `${money(r.real.margin)} (${fmtPct(r.real.marginPct)})`,
                  ],
                  ["Preço de hoje na loja", money(r.listed.price)],
                  ["BER ao preço de hoje, com taxas", fmtRowBer(r, r.listed.ber)],
                  ["BER só produto + UE, com a taxa inteira", fmtRowBer(r, r.productUe.ber)],
                ] as const
              ).map(([label, value]) => (
                <div key={label} className="flex justify-between gap-3">
                  <dt className="text-muted-foreground">{label}</dt>
                  <dd className="shrink-0 tabular-nums">
                    <Sensitive>{value}</Sensitive>
                  </dd>
                </div>
              ))}
            </dl>
            <div className="px-4 pb-4">
              <button
                type="button"
                onClick={() => onOpen(r)}
                className="min-h-10 w-full rounded-lg border border-border px-3 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-accent"
              >
                Ver o produto e o preço sugerido
              </button>
            </div>
          </details>
        </li>
      ))}
    </ul>
  );
}

function ProductTable({ rows, storeRoas, money, onOpen }: ListProps) {
  const th = "border-b border-border px-2 py-2 text-right align-bottom font-medium";
  const td = "border-b border-border px-2 py-2 text-right tabular-nums whitespace-nowrap";
  return (
    <div className="hidden overflow-x-auto rounded-lg border border-border bg-surface md:block">
      <table className="w-full text-sm">
        <thead className="text-xs text-muted-foreground">
          <tr>
            <th className={cn(th, "px-4 text-left")}>Produto</th>
            <th className={th}>Vendidos</th>
            <th className={th}>Preço de hoje</th>
            <th className={th}>Preço pago</th>
            <th className={th}>Custo + taxa UE</th>
            <th className={th}>
              Margem
              <HelpTip label="Margem" align="end">
                Por artigo: preço que o cliente pagou, menos custo do produto, taxa da UE e taxas de pagamento, antes de anúncios e
                agência. A taxa da UE é a que foi cobrada, repartida pelos artigos de cada encomenda.
              </HelpTip>
            </th>
            <th className={th}>
              BER só produto + UE
              <HelpTip label="BER só produto + UE" align="end">
                Preço de hoje ÷ (preço de hoje − custo − taxa da UE). É o BER da regra de preço, sem taxas de
                pagamento. A taxa da UE conta inteira em cada artigo, porque a encomenda pode levar só um. As outras
                colunas usam a taxa repartida pelos artigos da encomenda.
              </HelpTip>
            </th>
            <th className={th}>
              BER real
              <HelpTip label="BER real" align="end">
                Preço que o cliente pagou ÷ (esse preço − custo − taxa da UE − taxas de pagamento).
              </HelpTip>
            </th>
            <th className={th}>
              ROAS mínimo
              <HelpTip label="ROAS mínimo" align="end">
                BER real com a comissão da agência. Os anúncios deste produto só dão lucro acima deste ROAS.
              </HelpTip>
            </th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.key} className="cursor-pointer hover:bg-muted" onClick={() => onOpen(r)}>
              <td className="max-w-[260px] border-b border-border px-4 py-2 font-medium">
                <button type="button" className="block max-w-full truncate text-left hover:underline focus-visible:outline-2 focus-visible:outline-accent">
                  <Sensitive>{r.title}</Sensitive>
                </button>
                <MissingCost row={r} />
              </td>
              <td className={td}>{r.units}</td>
              <td className={td}>
                <Sensitive>{money(r.listed.price)}</Sensitive>
              </td>
              <td className={td}>
                <Sensitive>{money(r.real.price)}</Sensitive>
              </td>
              <td className={td}>
                <Sensitive>{r.unitsMissingCost >= r.units ? "—" : money(r.unitCost + r.unitEuFee)}</Sensitive>
              </td>
              <td className={td}>
                <Sensitive>{r.unitsMissingCost > 0 ? "—" : money(r.real.margin)}</Sensitive>
              </td>
              <td className={td}>
                <Sensitive>{fmtRowBer(r, r.productUe.ber)}</Sensitive>
              </td>
              <td className={td}>
                <Sensitive>{fmtRowBer(r, r.real.ber)}</Sensitive>
              </td>
              <td className={cn(td, "font-semibold", minTone(r, storeRoas))}>
                <Sensitive>{fmtRowBer(r, r.roasBreakEven)}</Sensitive>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
