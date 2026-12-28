"use client";

import { Fragment, useState } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ChevronRight, ListChecks } from "lucide-react";
import { Area, AreaChart, CartesianGrid, ReferenceLine, ResponsiveContainer, Tooltip, XAxis, YAxis } from "recharts";
import { StateMenu } from "@/app/(app)/agencia/state-menu";
import { SuspendedBanner } from "@/app/(app)/agencia/suspended-banner";
import { Badge, Delta, PageTitle, ShareBar, card, dayText, intText, moneyText, pctText, roasText, secondary, whenText } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import type { AgencyAccess, CampaignView, PerformanceView, StoreLine } from "@/lib/agency/views";
import { gaugePosition, type Metric, type SeriesPoint } from "@/lib/agency/performance-core";
import { STATE_INFO } from "@/lib/agency/states";
import { hrefWithScope } from "@/lib/scope-query";
import { cn } from "@/lib/utils";

type Tile = { key: Metric; label: string; good: "up" | "down" | "none"; text: (n: number | null, currency: string) => string };
const count = (n: number | null) => (n === null ? "—" : intText(n));
/** A mesma ordem dos oito quadros do painel anterior. */
const TILES: Tile[] = [
  { key: "storeRoas", label: "ROAS", good: "up", text: roasText },
  { key: "spend", label: "Valor gasto", good: "none", text: moneyText },
  { key: "impressions", label: "Impressões", good: "up", text: count },
  { key: "clicks", label: "Cliques", good: "up", text: count },
  { key: "conversions", label: "Conversões", good: "up", text: count },
  { key: "ctr", label: "CTR", good: "up", text: (n) => pctText(n, 2) },
  { key: "cpc", label: "CPC", good: "down", text: moneyText },
  { key: "cpa", label: "Custo por conversão", good: "down", text: moneyText },
];

/** Mostrador do ROAS da loja: o mínimo fica ao meio. Azul acima, vermelho abaixo. */
function Gauge({ roas, breakeven }: { roas: number | null; breakeven: number | null }) {
  const N = 32;
  const at = gaugePosition(roas, breakeven);
  const above = roas !== null && breakeven !== null && roas >= breakeven;
  return (
    <div className="relative h-36 w-36 shrink-0" role="img" aria-label={`ROAS da loja ${roasText(roas)}${breakeven ? `, mínimo ${roasText(breakeven)}` : ", mínimo por definir"}`}>
      <svg viewBox="0 0 120 120" className="h-full w-full" aria-hidden>
        {Array.from({ length: N }, (_, i) => {
          const angle = 135 + (270 * i) / (N - 1);
          const on = at !== null && (i / (N - 1)) * 100 <= at;
          return (
            <line key={i} x1="60" y1="6" x2="60" y2="17" transform={`rotate(${angle + 90} 60 60)`} strokeWidth="2.5" strokeLinecap="round" className={on ? (above ? "stroke-accent" : "stroke-negative") : "stroke-border"} />
          );
        })}
      </svg>
      <Sensitive className="absolute inset-0 flex flex-col items-center justify-center text-center">
        <span className="text-xl font-semibold tabular-nums">{roasText(roas)}</span>
        <span className="max-w-20 text-[11px] leading-tight text-muted-foreground">{breakeven ? `mínimo ${roasText(breakeven)}` : "mínimo por definir"}</span>
      </Sensitive>
    </div>
  );
}

function MetricChart({ series, tile, currency, breakeven }: { series: SeriesPoint[]; tile: Tile; currency: string; breakeven: number | null }) {
  const [table, setTable] = useState(false);
  if (series.length < 2) return <p className="rounded-xl border border-dashed border-border p-6 text-center text-sm text-muted-foreground">O gráfico mostra dia a dia. Escolha um período com 2 dias ou mais.</p>;
  const short = (k: string) => `${k.slice(8)}/${k.slice(5, 7)}`;
  const axis = (n: number) => (tile.key === "storeRoas" ? `${intText(n)}x` : tile.key === "ctr" ? `${intText(n)}%` : new Intl.NumberFormat("pt-PT", { notation: "compact", maximumFractionDigits: 2 }).format(n));
  return (
    <div>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h2 className="text-sm font-medium">{tile.label} por dia</h2>
        <button type="button" onClick={() => setTable((v) => !v)} aria-pressed={table} className="min-h-9 rounded-full px-3 text-xs font-medium text-muted-foreground hover:bg-muted">
          {table ? "Ver gráfico" : "Ver tabela"}
        </button>
      </div>
      {table ? (
        <div className="max-h-72 overflow-auto rounded-xl border border-border">
          <table className="w-full text-sm tabular-nums">
            <thead className="sticky top-0 bg-surface text-left text-xs text-muted-foreground">
              <tr>
                <th className="px-3 py-2 font-medium">Dia</th>
                <th className="px-3 py-2 text-right font-medium">{tile.label}</th>
                <th className="px-3 py-2 text-right font-medium">Vendas da loja</th>
                <th className="px-3 py-2 text-right font-medium">Valor gasto</th>
              </tr>
            </thead>
            <tbody>
              {[...series].reverse().map((p) => (
                <tr key={p.dateKey} className="border-t border-border">
                  <td className="px-3 py-2">{dayText(p.dateKey)}</td>
                  <td className="px-3 py-2 text-right"><Sensitive>{tile.text(p[tile.key], currency)}</Sensitive></td>
                  <td className="px-3 py-2 text-right"><Sensitive>{moneyText(p.revenue, currency)}</Sensitive></td>
                  <td className="px-3 py-2 text-right"><Sensitive>{moneyText(p.spend, currency)}</Sensitive></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="h-64 w-full min-w-0 sm:h-72" data-sensitive-chart>
          <ResponsiveContainer width="100%" height="100%">
            <AreaChart data={series} margin={{ top: 8, right: 8, bottom: 0, left: 0 }} accessibilityLayer>
              <CartesianGrid vertical={false} stroke="var(--border)" />
              <XAxis dataKey="dateKey" tickFormatter={short} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} minTickGap={24} />
              <YAxis width={48} tickFormatter={axis} tick={{ fontSize: 11, fill: "var(--muted-foreground)" }} tickLine={false} axisLine={false} domain={[0, "auto"]} />
              {tile.key === "storeRoas" && breakeven && (
                <ReferenceLine y={breakeven} ifOverflow="extendDomain" stroke="var(--muted-foreground)" strokeDasharray="4 4" label={{ value: `Mínimo ${roasText(breakeven)}`, position: "insideTopRight", fontSize: 11, fill: "var(--muted-foreground)" }} />
              )}
              <Tooltip
                cursor={{ stroke: "var(--muted-foreground)", strokeDasharray: "3 3" }}
                content={({ active, payload }) => {
                  const p = payload?.[0]?.payload as SeriesPoint | undefined;
                  if (!active || !p) return null;
                  return (
                    <div className="rounded-xl border border-border bg-surface px-3 py-2 text-xs tabular-nums">
                      <p className="text-muted-foreground">{dayText(p.dateKey)}</p>
                      <p className="mt-1 text-sm font-semibold">{tile.text(p[tile.key], currency)} <span className="font-normal text-muted-foreground">{tile.label}</span></p>
                      <p className="mt-0.5">{moneyText(p.revenue, currency)} <span className="text-muted-foreground">vendas</span></p>
                      {tile.key !== "spend" && <p>{moneyText(p.spend, currency)} <span className="text-muted-foreground">gasto</span></p>}
                    </div>
                  );
                }}
              />
              <Area type="monotone" dataKey={tile.key} stroke="var(--accent)" strokeWidth={2} fill="var(--accent)" fillOpacity={0.14} connectNulls={false} dot={false} activeDot={{ r: 4, stroke: "var(--surface)", strokeWidth: 2 }} isAnimationActive={false} />
            </AreaChart>
          </ResponsiveContainer>
        </div>
      )}
    </div>
  );
}

/** Das visualizações às vendas. Entre passos perde-se quase tudo, por isso mostra-se a taxa e não barras. */
function Funnel({ view }: { view: PerformanceView }) {
  const t = view.overall.now;
  const steps = [
    { label: "Impressões", value: t.impressions, rate: null as string | null },
    { label: "Cliques", value: t.clicks, rate: `CTR ${pctText(t.ctr, 2)}` },
    { label: "Conversões", value: t.conversions, rate: `Taxa de conversão ${pctText(t.convRate, 2)}` },
  ];
  return (
    <section className={card}>
      <h2 className="font-semibold">Das visualizações às vendas</h2>
      <ol className="mt-4 grid gap-3 sm:grid-cols-3">
        {steps.map((s) => (
          <li key={s.label} className="rounded-xl bg-accent/10 p-4">
            <span className="block text-sm text-muted-foreground">{s.label}</span>
            <Sensitive className="mt-1 block text-2xl font-semibold tabular-nums">{intText(s.value)}</Sensitive>
            <span className="mt-1 block text-xs text-muted-foreground">{s.rate ?? "Vezes que o anúncio apareceu"}</span>
          </li>
        ))}
      </ol>
    </section>
  );
}

const cell = "px-3 py-3 text-right tabular-nums";
const head = "px-3 py-2 text-right text-xs font-medium text-muted-foreground";

function CampaignTable({ rows, view }: { rows: CampaignView[]; view: PerformanceView }) {
  const [open, setOpen] = useState<string | null>(null);
  const [onlyActive, setOnlyActive] = useState(false);
  const active = rows.filter((r) => r.active).length;
  const shown = onlyActive ? rows.filter((r) => r.active) : rows;
  const c = view.currency;
  const total = view.overall.now;
  return (
    <section className={cn(card, "px-0 sm:px-0")}>
      <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
        <h2 className="font-semibold">
          Campanhas <span className="ml-1 text-sm font-normal text-muted-foreground">{active} {active === 1 ? "ativa" : "ativas"}</span>
        </h2>
        <button type="button" aria-pressed={onlyActive} onClick={() => setOnlyActive((v) => !v)} className={cn(secondary, onlyActive && "border-accent text-accent")}>
          Só ativas
        </button>
      </div>
      {shown.length === 0 ? (
        <p className="px-4 pt-4 text-sm text-muted-foreground sm:px-6">Nenhuma campanha do Google com movimento neste período.</p>
      ) : (
        <div className="mt-3 overflow-x-auto px-1 sm:px-3">
          <table className="w-full min-w-[44rem] text-sm">
            <thead>
              <tr>
                <th className={cn(head, "text-left")}>Campanha</th>
                <th className={cn(head, "text-left")}>Quota do gasto</th>
                <th className={head}>Gasto</th>
                <th className={head}>Conv.</th>
                <th className={head}>ROAS</th>
                <th className={head}>Orçamento diário</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((r) => {
                const isOpen = open === r.id;
                return (
                  <Fragment key={r.id}>
                    <tr className="border-t border-border">
                      <td className="px-3 py-3">
                        <button type="button" aria-expanded={isOpen} onClick={() => setOpen(isOpen ? null : r.id)} className="flex min-h-10 max-w-md items-center gap-3 text-left">
                          <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-muted">
                            <ChevronRight className={cn("h-4 w-4 transition-transform motion-reduce:transition-none", isOpen && "rotate-90")} aria-hidden />
                          </span>
                          <Sensitive className="font-medium break-words">{r.name}</Sensitive>
                          <Badge tone={r.active ? "good" : "neutral"}>{r.active ? "Ativa" : "Parada"}</Badge>
                        </button>
                      </td>
                      <td className="px-3 py-3"><ShareBar value={r.share} /></td>
                      <td className={cn(cell, "font-medium")}><Sensitive>{moneyText(r.spend, c)}</Sensitive></td>
                      <td className={cell}><Sensitive>{intText(r.conversions)}</Sensitive></td>
                      <td className={cn(cell, "font-medium")}><Sensitive>{roasText(r.roas)}</Sensitive></td>
                      <td className={cn(cell, "text-muted-foreground")}><Sensitive>{moneyText(r.budget, r.budgetCurrency)}</Sensitive></td>
                    </tr>
                    {isOpen && (
                      <tr>
                        <td colSpan={6} className="px-3 pb-4">
                          <dl className="grid grid-cols-2 gap-3 rounded-xl bg-muted/60 p-4 sm:grid-cols-4 lg:grid-cols-7">
                            {(
                              [
                                ["Valor de conversão", moneyText(r.value, c)],
                                ["Impressões", intText(r.impressions)],
                                ["Cliques", intText(r.clicks)],
                                ["CTR", pctText(r.ctr, 2)],
                                ["CPC", moneyText(r.cpc, c)],
                                ["Custo por conversão", moneyText(r.cpa, c)],
                                ["Taxa de conversão", pctText(r.convRate, 2)],
                              ] as const
                            ).map(([k, v]) => (
                              <div key={k}>
                                <dt className="text-xs text-muted-foreground">{k}</dt>
                                <dd className="mt-0.5 font-medium tabular-nums"><Sensitive>{v}</Sensitive></dd>
                              </div>
                            ))}
                          </dl>
                          {r.reason && <p className="mt-2 px-1 text-sm text-muted-foreground">Na última leitura: {r.reason}</p>}
                        </td>
                      </tr>
                    )}
                  </Fragment>
                );
              })}
              <tr className="border-t border-border font-medium">
                <td className="px-3 py-3">Total de todas</td>
                <td />
                <td className={cell}><Sensitive>{moneyText(total.spend, c)}</Sensitive></td>
                <td className={cell}><Sensitive>{intText(total.conversions)}</Sensitive></td>
                <td className={cell}><Sensitive>{roasText(total.roas)}</Sensitive></td>
                <td className={cn(cell, "text-muted-foreground")}><Sensitive>{moneyText(view.store?.dailyBudget ?? null, view.store?.currency ?? c)}</Sensitive></td>
              </tr>
            </tbody>
          </table>
        </div>
      )}
      <p className="px-4 pt-3 text-xs text-muted-foreground sm:px-6">O ROAS de cada campanha é o que o Google lhe atribui. O do topo usa todas as vendas da loja, por isso costuma ser mais alto.</p>
    </section>
  );
}

function StoresTable({ rows, currency, access }: { rows: StoreLine[]; currency: string; access: AgencyAccess }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const href = (id: string) => {
    const q = new URLSearchParams(params);
    q.set("store", id);
    return `${pathname}?${q}`;
  };
  return (
    <section className={cn(card, "px-0 sm:px-0")}>
      <h2 className="px-4 font-semibold sm:px-6">Lojas</h2>
      <div className="mt-3 overflow-x-auto px-1 sm:px-3">
        <table className="w-full min-w-[56rem] text-sm">
          <thead>
            <tr>
              <th className={cn(head, "text-left")}>Loja</th>
              <th className={cn(head, "text-left")}>Estado</th>
              <th className={cn(head, "text-left")}>Quota do gasto</th>
              <th className={head}>Gasto</th>
              <th className={head}>Vendas</th>
              <th className={head}>ROAS</th>
              <th className={head}>Conv.</th>
              <th className={head}>Custo/conv.</th>
              <th className={head}>CTR</th>
              <th className={head}>Orçamento diário</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ store: s, totals: t, share }) => {
              const low = s.breakeven !== null && t.storeRoas !== null && t.storeRoas < s.breakeven;
              return (
                <tr key={s.id} className="border-t border-border">
                  <td className="px-3 py-3">
                    <Link href={href(s.id)} className="inline-flex min-h-10 min-w-36 items-center font-medium underline-offset-4 hover:underline"><Sensitive>{s.name}</Sensitive></Link>
                  </td>
                  <td className="px-3 py-3">
                    {s.suspended ? <Badge tone="bad">Suspensa</Badge> : s.enrolled ? <Badge tone={s.state === "scale_on" ? "good" : s.state === "maintain" ? "accent" : "warn"}>{STATE_INFO[s.state].label}</Badge> : <Badge>Desligada</Badge>}
                  </td>
                  <td className="px-3 py-3"><ShareBar value={share} /></td>
                  <td className={cn(cell, "font-medium")}><Sensitive>{moneyText(t.spend, currency)}</Sensitive></td>
                  <td className={cell}><Sensitive>{moneyText(t.revenue, currency)}</Sensitive></td>
                  <td className={cn(cell, "font-medium", low && "text-negative")}><Sensitive>{roasText(t.storeRoas)}</Sensitive></td>
                  <td className={cell}><Sensitive>{intText(t.conversions)}</Sensitive></td>
                  <td className={cell}><Sensitive>{moneyText(t.cpa, currency)}</Sensitive></td>
                  <td className={cell}>{pctText(t.ctr, 2)}</td>
                  <td className={cn(cell, "text-muted-foreground")}><Sensitive>{moneyText(s.dailyBudget, s.currency)}</Sensitive></td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {rows.every((r) => !r.store.enrolled) && (
        <p className="px-4 pt-3 text-xs text-muted-foreground sm:px-6">
          Nenhuma loja está ligada na Agência. {access.isOwner ? "Liga-se em Definições da loja." : "O proprietário liga-as em Definições da loja."}
        </p>
      )}
    </section>
  );
}

export function PerformanceClient({ view, access }: { view: PerformanceView; access: AgencyAccess }) {
  const params = useSearchParams();
  const [metric, setMetric] = useState<Metric>("storeRoas");
  const { overall: o, currency: c, store } = view;
  const tile = TILES.find((t) => t.key === metric)!;
  return (
    <div className="mx-auto max-w-6xl space-y-4">
      <PageTitle
        title={store?.name ?? "Todas as lojas"}
        badge={store && <StateMenu key={store.id} store={store} canEdit={access.canEdit} isOwner={access.isOwner} />}
        sub={view.syncedAt ? `Atualizado a ${whenText(view.syncedAt)}. O Google volta a ser lido durante a noite.` : "Ainda não há gastos do Google gravados neste período."}
      />

      {store?.suspended ? (
        <SuspendedBanner store={store} canEdit={access.canEdit} />
      ) : (
        <Link href={hrefWithScope("/agencia/decisoes", params)} className={cn("flex min-h-12 items-center gap-3 rounded-2xl border px-4 py-3 text-sm", view.pending ? "border-accent/50 bg-accent/10 font-medium" : "border-border text-muted-foreground hover:bg-muted")}>
          <ListChecks className="h-4 w-4 shrink-0" aria-hidden />
          <span className="flex-1">{view.pending === 0 ? "Nada à espera de resposta." : view.pending === 1 ? "1 mudança à espera de resposta." : `${view.pending} mudanças à espera de resposta.`}</span>
          <ChevronRight className="h-4 w-4 shrink-0" aria-hidden />
        </Link>
      )}

      <section className={cn(card, "space-y-5")}>
        <div className="flex flex-wrap items-center justify-between gap-6">
          <div>
            <p className="text-sm text-muted-foreground">{store ? "Vendas da loja" : "Vendas das lojas"}</p>
            <Sensitive className="mt-1 block text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">{moneyText(o.now.revenue, c)}</Sensitive>
            <p className="mt-2 flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
              <Delta value={o.delta.revenue} className="text-sm" />
              <Sensitive>{o.revenueDiff >= 0 ? "+" : "−"}{moneyText(Math.abs(o.revenueDiff), c)}</Sensitive> face ao período anterior
            </p>
          </div>
          <div className="flex w-full flex-wrap items-center justify-center gap-6 sm:w-auto">
            <dl className="min-w-52 flex-1 space-y-2 text-sm">
              <div className="flex justify-between gap-6">
                <dt className="text-muted-foreground">Valor gasto</dt>
                <dd className="font-medium tabular-nums"><Sensitive>{moneyText(o.now.spend, c)}</Sensitive></dd>
              </div>
              <div className="flex justify-between gap-6">
                <dt className="text-muted-foreground">Conversões no Google</dt>
                <dd className="font-medium tabular-nums"><Sensitive>{moneyText(o.now.value, c)}</Sensitive></dd>
              </div>
              <div className="flex justify-between gap-6">
                <dt className="text-muted-foreground">ROAS do Google</dt>
                <dd className="font-medium tabular-nums"><Sensitive>{roasText(o.now.roas)}</Sensitive></dd>
              </div>
              {store?.dailyBudget != null && (
                <div className="flex justify-between gap-6">
                  <dt className="text-muted-foreground">Orçamento por dia</dt>
                  <dd className="font-medium tabular-nums"><Sensitive>{moneyText(store.dailyBudget, store.currency)}</Sensitive></dd>
                </div>
              )}
            </dl>
            {store && <Gauge roas={o.now.storeRoas} breakeven={store.breakeven} />}
          </div>
        </div>

        <div className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4" role="group" aria-label="Métrica do gráfico">
          {TILES.map((t) => (
            <button
              key={t.key}
              type="button"
              aria-pressed={metric === t.key}
              onClick={() => setMetric(t.key)}
              className={cn("min-w-0 rounded-xl border p-3 text-left transition-colors sm:p-4", metric === t.key ? "border-foreground" : "border-border hover:bg-muted/60")}
            >
              <span className="block truncate text-xs text-muted-foreground">{t.label}</span>
              <span className="mt-1 flex flex-wrap items-baseline gap-x-2">
                <Sensitive className="text-lg font-semibold tabular-nums">{t.text(o.now[t.key], c)}</Sensitive>
                <Delta value={o.delta[t.key]} good={t.good} />
              </span>
            </button>
          ))}
        </div>

        <MetricChart series={view.series} tile={tile} currency={c} breakeven={store?.breakeven ?? null} />
        {view.cut && <p className="text-xs text-warning">O período é maior do que um ano: aqui conta só o último ano.</p>}
        {view.includesToday && <p className="text-xs text-muted-foreground">O dia de hoje ainda vai a meio: compare com cuidado.</p>}
      </section>

      <Funnel view={view} />
      {store ? <CampaignTable rows={view.campaigns} view={view} /> : <StoresTable rows={view.stores} currency={c} access={access} />}
    </div>
  );
}
