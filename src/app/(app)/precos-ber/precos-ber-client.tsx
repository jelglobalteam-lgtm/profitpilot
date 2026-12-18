"use client";

import { Fragment, useCallback, useMemo, useRef, useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { ExternalLink, RefreshCw } from "lucide-react";
import { useWorkspace } from "@/components/workspace-context";
import { Sensitive } from "@/components/privacy-mode";
import {
  DEFAULT_MIN_MARGIN_EUR,
  DEFAULT_TARGET_BER,
  TOP3_MAX_BER,
  checkPrice,
  scaleCompareAt,
  suggestPrice,
  type PriceRule,
  type PriceRuleMode,
} from "@/lib/ber-pricing-core";
import type { PriceChangeResult, PriceChangeView, PricingCell, PricingTable } from "@/lib/ber-pricing";
import { periodQueryFromSearchParams } from "@/lib/period";
import { cn, formatCurrency } from "@/lib/utils";

type Response = PricingTable & { changes: PriceChangeView[]; canEdit: boolean };

const ratio = (v: number | null) => (v == null ? "—" : v.toFixed(2).replace(".", ","));
const parse = (s: string) => {
  const n = Number(s.trim().replace(",", "."));
  return s.trim() && Number.isFinite(n) ? n : null;
};
const cellKey = (c: Pick<PricingCell, "storeId" | "productId">) => `${c.storeId}|${c.productId}`;
const inputCls = "rounded-md border border-border bg-background px-2 py-1 text-sm tabular-nums outline-none focus:border-accent";
const buttonCls = "rounded-md border border-border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50";

const MODES: { id: PriceRuleMode; label: string }[] = [
  { id: "ber", label: "BER" },
  { id: "margem", label: "Margem mínima" },
  { id: "ambas", label: "As duas" },
];
const LINK_LABEL: Record<PricingCell["link"], string> = {
  vendido: "Vendido nesta loja",
  jel: "Mesmo código JEL",
  imagem: "Mesmas fotografias",
  nome: "Mesmo nome",
  sku: "Mesmo SKU",
};

export function PrecosBerClient({ storeId }: { storeId: string | null }) {
  const { workspaceId } = useWorkspace();
  const searchParams = useSearchParams();
  const queryClient = useQueryClient();
  const periodKey = periodQueryFromSearchParams(searchParams);
  const queryKey = ["ber-pricing", workspaceId, storeId, periodKey];

  const [mode, setMode] = useState<PriceRuleMode>("ber");
  const [berText, setBerText] = useState(String(DEFAULT_TARGET_BER).replace(".", ","));
  const [marginText, setMarginText] = useState(String(DEFAULT_MIN_MARGIN_EUR));
  const [onlyFailing, setOnlyFailing] = useState(true);
  const [search, setSearch] = useState("");
  const [prices, setPrices] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<Record<string, boolean>>({});
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [results, setResults] = useState<Record<string, PriceChangeResult>>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [indexing, setIndexing] = useState<string | null>(null);
  const indexingRef = useRef(false);

  const { data, isLoading, isError, isFetching, refetch } = useQuery({
    queryKey,
    queryFn: async (): Promise<Response> => {
      const q = new URLSearchParams(periodKey);
      if (storeId) q.set("store", storeId);
      const res = await fetch(`/api/products/ber-pricing?${q}`, { cache: "no-store" });
      if (!res.ok) throw new Error("Falha ao carregar os preços.");
      return res.json();
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const rule: PriceRule = useMemo(
    () => ({ mode, ber: parse(berText) ?? DEFAULT_TARGET_BER, marginEur: parse(marginText) ?? DEFAULT_MIN_MARGIN_EUR }),
    [mode, berText, marginText],
  );

  const evaluate = useCallback(
    (c: PricingCell) => {
      if (c.cost == null) return { check: null, suggestion: null };
      const check = checkPrice(c.price, c.cost, c.euFee, rule, c.currency);
      return { check, suggestion: check.ok ? null : suggestPrice(c.cost, c.euFee, rule, c.currency) };
    },
    [rule],
  );

  const groups = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.groups ?? []).filter((g) => {
      if (q && !g.cells.some((c) => c.title.toLowerCase().includes(q)) && !(g.jel ?? "").toLowerCase().includes(q)) return false;
      return !onlyFailing || g.cells.some((c) => c.cost == null || evaluate(c).check?.ok === false);
    });
  }, [data, search, onlyFailing, evaluate]);

  const allCells = useMemo(() => new Map((data?.groups ?? []).flatMap((g) => g.cells).map((c) => [cellKey(c), c])), [data]);

  const targetOf = (c: PricingCell): number | null => {
    const typed = prices[cellKey(c)];
    return typed != null ? parse(typed) : evaluate(c).suggestion;
  };
  const selection = [...allCells.values()]
    .filter((c) => picked[cellKey(c)])
    .map((c) => ({ cell: c, price: targetOf(c) }))
    .filter((x): x is { cell: PricingCell; price: number } => x.price != null && x.price !== x.cell.price);

  function pickSuggested() {
    const next: Record<string, boolean> = {};
    for (const g of groups) for (const c of g.cells) if (evaluate(c).suggestion != null && c.active) next[cellKey(c)] = true;
    setPicked(next);
  }

  async function buildIndex() {
    if (!data || indexingRef.current) return;
    indexingRef.current = true;
    const run = `r${Date.now()}`;
    try {
      for (const s of data.stores) {
        let cursor: string | null = null;
        let read = 0;
        do {
          setIndexing(`${s.name}: ${read} produtos lidos`);
          const res = await fetch("/api/products/link-index", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ storeId: s.id, run, cursor }),
          });
          const json = (await res.json()) as { cursor?: string | null; read?: number; error?: string };
          if (!res.ok) throw new Error(json.error ?? "Não foi possível ler o catálogo.");
          cursor = json.cursor ?? null;
          read += json.read ?? 0;
        } while (cursor);
      }
      setNotice("Catálogos lidos. Os produtos já aparecem ligados entre lojas.");
      await refetch();
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Não foi possível ler os catálogos.");
    } finally {
      indexingRef.current = false;
      setIndexing(null);
    }
  }

  async function apply() {
    setBusy(true);
    setNotice(null);
    const collected: Record<string, PriceChangeResult> = {};
    try {
      for (let i = 0; i < selection.length; i += 10) {
        const res = await fetch("/api/products/ber-pricing", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            changes: selection.slice(i, i + 10).map(({ cell, price }) => ({ storeId: cell.storeId, productId: cell.productId, price })),
          }),
        });
        const json = (await res.json()) as { results?: PriceChangeResult[]; error?: string };
        if (!res.ok) throw new Error(json.error ?? "Não foi possível alterar os preços.");
        for (const r of json.results ?? []) collected[cellKey(r)] = r;
      }
    } catch (e) {
      setNotice(e instanceof Error ? e.message : "Não foi possível alterar os preços.");
    }
    const list = Object.values(collected);
    const ok = list.filter((r) => r.ok).length;
    setResults(collected);
    if (list.length) {
      setNotice(ok === list.length ? `${ok} ${ok === 1 ? "preço alterado" : "preços alterados"}.` : `${ok} de ${list.length} alterados. Veja o motivo em cada linha.`);
      setPicked({});
      setPrices({});
    }
    setConfirming(false);
    setBusy(false);
    await queryClient.invalidateQueries({ queryKey: ["ber-pricing"] });
  }

  async function revert(id: string) {
    setBusy(true);
    const res = await fetch("/api/products/ber-pricing/revert", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ id }),
    });
    const json = (await res.json().catch(() => ({}))) as { message?: string; error?: string };
    setNotice(json.message ?? json.error ?? "Não foi possível repor o preço.");
    setBusy(false);
    await queryClient.invalidateQueries({ queryKey: ["ber-pricing"] });
  }

  if (isLoading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-14 w-64 animate-pulse rounded-lg bg-muted" />
        <div className="h-96 animate-pulse rounded-lg border border-border bg-muted" />
      </div>
    );
  }
  if (isError || !data) {
    return (
      <p className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">
        Não foi possível carregar os preços. Atualize a página para tentar de novo.
      </p>
    );
  }

  const failing = [...allCells.values()].filter((c) => evaluate(c).check?.ok === false).length;
  const noCost = [...allCells.values()].filter((c) => c.cost == null && c.units > 0).length;

  return (
    <div className="space-y-4 pb-24">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">Preços por BER</h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Produtos vendidos em {data.periodLabel.toLowerCase()}, com o preço e o COG lidos agora da Shopify.
          </p>
        </div>
        <button type="button" className={cn(buttonCls, "inline-flex items-center gap-2")} disabled={isFetching} onClick={() => void refetch()}>
          <RefreshCw className={cn("h-4 w-4", isFetching && "animate-spin")} /> Ler de novo
        </button>
      </div>

      <section className="space-y-3 rounded-lg border border-border bg-surface p-4">
        <div className="flex flex-wrap items-end gap-x-5 gap-y-3">
          <div>
            <p className="mb-1 text-[13px] text-muted-foreground">Regra</p>
            <div className="inline-flex overflow-hidden rounded-md border border-border" role="group" aria-label="Regra de preço">
              {MODES.map((m) => (
                <button
                  key={m.id}
                  type="button"
                  aria-pressed={mode === m.id}
                  onClick={() => setMode(m.id)}
                  className={cn("px-3 py-1.5 text-sm", mode === m.id ? "bg-accent text-accent-foreground" : "hover:bg-muted")}
                >
                  {m.label}
                </button>
              ))}
            </div>
          </div>
          <label className={cn("text-[13px] text-muted-foreground", mode === "margem" && "opacity-50")}>
            BER alvo
            <input className={cn(inputCls, "mt-1 block w-24 text-foreground")} inputMode="decimal" value={berText} disabled={mode === "margem"} onChange={(e) => setBerText(e.target.value)} />
          </label>
          <label className={cn("text-[13px] text-muted-foreground", mode === "ber" && "opacity-50")}>
            Margem mínima (€)
            <input className={cn(inputCls, "mt-1 block w-24 text-foreground")} inputMode="decimal" value={marginText} disabled={mode === "ber"} onChange={(e) => setMarginText(e.target.value)} />
          </label>
          <label className="text-[13px] text-muted-foreground">
            Procurar
            <input className={cn(inputCls, "mt-1 block w-48 text-foreground")} value={search} placeholder="Nome ou código JEL" onChange={(e) => setSearch(e.target.value)} />
          </label>
          <label className="flex items-center gap-2 pb-1.5 text-sm">
            <input type="checkbox" checked={onlyFailing} onChange={(e) => setOnlyFailing(e.target.checked)} />
            Só os que falham a regra
          </label>
          {data.canEdit && (
            <button type="button" className={cn(buttonCls, "ml-auto")} onClick={pickSuggested} disabled={failing === 0}>
              Selecionar sugestões
            </button>
          )}
        </div>
        <p className="text-xs text-muted-foreground">
          BER = preço ÷ (preço − COG − taxa UE). Taxa UE:{" "}
          {data.stores.map((s) => `${s.name} ${s.euFee ? formatCurrency(s.euFee) : "sem taxa"}`).join(" · ")}. Não inclui descontos, taxas de
          pagamento nem agência: esses estão na Análise BER. Os preços terminam em x4,95 ou x9,95 e o desconto mantém a percentagem.
        </p>
        <p className="text-sm">
          {failing} {failing === 1 ? "preço falha" : "preços falham"} a regra
          {noCost > 0 && `, ${noCost} ${noCost === 1 ? "produto vendido não tem" : "produtos vendidos não têm"} custo na Shopify`}.
        </p>
      </section>

      {(data.indexStale || indexing) && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 text-sm">
          <span>
            {indexing
              ? `A ler os catálogos. ${indexing}.`
              : "Para ligar o mesmo produto entre lojas é preciso ler os catálogos (cerca de 2 minutos, uma vez por semana)."}
          </span>
          {!indexing && data.canEdit && (
            <button type="button" className={buttonCls} onClick={() => void buildIndex()}>
              Ler catálogos
            </button>
          )}
        </div>
      )}
      {data.errors.map((e) => (
        <p key={e} className="rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{e}</p>
      ))}
      {notice && <p role="status" className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">{notice}</p>}

      <div className="overflow-x-auto rounded-lg border border-border bg-surface">
        <table className="w-full min-w-[980px] text-left text-sm">
          <thead className="text-[13px] text-muted-foreground">
            <tr>
              <th className="w-9 p-3"><span className="sr-only">Selecionar</span></th>
              <th className="p-3 font-medium">Loja</th>
              <th className="p-3 text-right font-medium">Vendidos</th>
              <th className="p-3 text-right font-medium">COG</th>
              <th className="p-3 text-right font-medium">Taxa UE</th>
              <th className="p-3 text-right font-medium">Preço atual</th>
              <th className="p-3 text-right font-medium">BER</th>
              <th className="p-3 text-right font-medium">Margem</th>
              <th className="p-3 text-right font-medium">Preço novo</th>
              <th className="p-3 text-right font-medium">BER novo</th>
              <th className="p-3 text-right font-medium">Margem nova</th>
            </tr>
          </thead>
          <tbody>
            {groups.length === 0 && (
              <tr>
                <td colSpan={11} className="p-8 text-center text-muted-foreground">
                  {onlyFailing ? "Nenhum produto falha a regra neste período." : "Sem produtos vendidos neste período."}
                </td>
              </tr>
            )}
            {groups.map((g) => {
              const costs = g.cells.filter((c) => c.cost != null && c.currency === "EUR" && c.euFee > 0);
              const cheapest = costs.length > 1 ? costs.reduce((a, b) => ((b.cost ?? 0) < (a.cost ?? 0) ? b : a)) : null;
              return (
                <Fragment key={g.key}>
                  <tr className="border-t border-border bg-muted/40">
                    <td colSpan={11} className="px-3 py-2">
                      <div className="flex items-center gap-3">
                        {g.imageUrl && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={`${g.imageUrl}${g.imageUrl.includes("?") ? "&" : "?"}width=80`} alt="" className="h-10 w-10 shrink-0 rounded object-cover" loading="lazy" />
                        )}
                        <div className="min-w-0">
                          <Sensitive className="block truncate font-medium">{g.title}</Sensitive>
                          <span className="text-xs text-muted-foreground">
                            {g.units} un. vendidas{g.jel ? ` · ${g.jel}` : ""}
                            {g.cells.length === 1 && data.stores.length > 1 ? " · só encontrado nesta loja" : ""}
                          </span>
                        </div>
                      </div>
                    </td>
                  </tr>
                  {g.cells.map((c) => {
                    const k = cellKey(c);
                    const { check } = evaluate(c);
                    const next = targetOf(c);
                    const nextCheck = next != null && c.cost != null ? checkPrice(next, c.cost, c.euFee, rule, c.currency) : null;
                    const money = (v: number) => formatCurrency(v, c.currency);
                    const dearer = cheapest && cheapest !== c && c.cost != null && c.currency === "EUR" && c.euFee > 0 && c.cost - (cheapest.cost ?? 0) >= 0.5;
                    const result = results[k];
                    const tone = (p: typeof check) => (p == null ? "" : p.ok ? "text-positive" : "text-negative");
                    return (
                      <tr key={k} className="border-t border-border/60 align-top">
                        <td className="p-3">
                          {data.canEdit && (
                            <input
                              type="checkbox"
                              aria-label={`Alterar ${c.title} em ${c.storeName}`}
                              checked={Boolean(picked[k])}
                              onChange={(e) => setPicked((x) => ({ ...x, [k]: e.target.checked }))}
                            />
                          )}
                        </td>
                        <td className="p-3">
                          <a href={c.adminUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 font-medium hover:underline">
                            {c.storeName} <ExternalLink className="h-3 w-3 text-muted-foreground" />
                          </a>
                          <span className="mt-0.5 block max-w-[260px] truncate text-xs text-muted-foreground" title={`${c.title} (${LINK_LABEL[c.link]})`}>
                            {c.title}
                          </span>
                          {!c.active && <span className="block text-xs text-muted-foreground">Produto inativo</span>}
                          {c.topIn.length > 0 && (
                            <span className="block max-w-[260px] text-xs text-muted-foreground">
                              Nos 3 primeiros de {c.topIn.join(", ")}: aceita BER até {ratio(TOP3_MAX_BER)}
                            </span>
                          )}
                          {result && <span className={cn("block text-xs", result.ok ? "text-positive" : "text-negative")}>{result.message}</span>}
                        </td>
                        <td className="p-3 text-right tabular-nums">{c.units}</td>
                        <td className="p-3 text-right tabular-nums">
                          {c.cost == null ? <span className="text-negative">sem custo</span> : <Sensitive>{money(c.cost)}</Sensitive>}
                          {c.costMin != null && c.cost != null && c.cost - c.costMin >= 0.01 && (
                            <span className="block text-xs text-muted-foreground">desde {money(c.costMin)}</span>
                          )}
                          {dearer && cheapest && (
                            <span className="block text-xs text-negative">{money(cheapest.cost ?? 0)} em {cheapest.storeName}</span>
                          )}
                        </td>
                        <td className="p-3 text-right tabular-nums">{c.euFee ? money(c.euFee) : "—"}</td>
                        <td className="p-3 text-right tabular-nums">
                          {money(c.price)}
                          {c.priceMax > c.price && <span className="block text-xs text-muted-foreground">até {money(c.priceMax)}</span>}
                          {c.compareAt != null && <span className="block text-xs text-muted-foreground line-through">{money(c.compareAt)}</span>}
                        </td>
                        <td className={cn("p-3 text-right font-semibold tabular-nums", tone(check))}>{ratio(check?.ber ?? null)}</td>
                        <td className={cn("p-3 text-right tabular-nums", (check?.margin ?? 1) <= 0 && "text-negative")}>{check ? money(check.margin) : "—"}</td>
                        <td className="p-3 text-right">
                          {data.canEdit ? (
                            <input
                              className={cn(inputCls, "w-24 text-right")}
                              inputMode="decimal"
                              aria-label={`Preço novo de ${c.title} em ${c.storeName}`}
                              value={prices[k] ?? (next != null ? next.toFixed(2).replace(".", ",") : "")}
                              placeholder={c.price.toFixed(2).replace(".", ",")}
                              onChange={(e) => {
                                setPrices((x) => ({ ...x, [k]: e.target.value }));
                                setPicked((x) => ({ ...x, [k]: e.target.value.trim() !== "" }));
                              }}
                            />
                          ) : next != null ? money(next) : "—"}
                          {next != null && next !== c.price && c.compareAt != null && (
                            <span className="mt-0.5 block text-xs text-muted-foreground line-through">{money(scaleCompareAt(c.price, c.compareAt, next) ?? 0)}</span>
                          )}
                        </td>
                        <td className={cn("p-3 text-right font-semibold tabular-nums", tone(nextCheck))}>{ratio(nextCheck?.ber ?? null)}</td>
                        <td className="p-3 text-right tabular-nums">{nextCheck ? money(nextCheck.margin) : "—"}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              );
            })}
          </tbody>
        </table>
      </div>
      {data.truncated > 0 && (
        <p className="text-xs text-muted-foreground">Mostra os 150 produtos mais vendidos. Ficaram {data.truncated} de fora: escolha um período mais curto para os ver.</p>
      )}

      {data.changes.length > 0 && (
        <details className="rounded-lg border border-border bg-surface p-4">
          <summary className="cursor-pointer text-sm font-medium">Últimas alterações de preço ({data.changes.length})</summary>
          <ul className="mt-3 divide-y divide-border text-sm">
            {data.changes.map((h) => (
              <li key={h.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                <span className="min-w-0">
                  <span className="font-medium">{h.storeName}</span> · {h.title}
                  <span className="block text-xs tabular-nums text-muted-foreground">
                    {formatCurrency(h.from, h.currency)} para {formatCurrency(h.to, h.currency)} ·{" "}
                    {new Date(h.at).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" })}
                  </span>
                </span>
                {h.reverted ? (
                  <span className="text-xs text-muted-foreground">Reposto</span>
                ) : (
                  data.canEdit && <button type="button" className={buttonCls} disabled={busy} onClick={() => void revert(h.id)}>Repor preço anterior</button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}

      {selection.length > 0 && (
        <div className="fixed inset-x-0 bottom-16 z-30 mx-auto flex w-[min(96vw,760px)] flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface p-3 shadow-lg lg:bottom-4">
          <span className="text-sm">
            {selection.length} {selection.length === 1 ? "preço" : "preços"} em{" "}
            {new Set(selection.map((s) => s.cell.storeId)).size === 1 ? selection[0].cell.storeName : `${new Set(selection.map((s) => s.cell.storeId)).size} lojas`}
          </span>
          <div className="flex gap-2">
            <button type="button" className={buttonCls} onClick={() => { setPicked({}); setPrices({}); }}>Limpar</button>
            <button type="button" className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground" onClick={() => setConfirming(true)}>
              Rever e alterar
            </button>
          </div>
        </div>
      )}

      {confirming && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" role="dialog" aria-modal="true" aria-labelledby="confirmar-precos">
          <div className="flex max-h-[85vh] w-full max-w-xl flex-col rounded-lg border border-border bg-surface p-4">
            <h2 id="confirmar-precos" className="text-base font-semibold">
              Alterar {selection.length} {selection.length === 1 ? "preço" : "preços"} na Shopify?
            </h2>
            <ul className="mt-3 min-h-0 flex-1 divide-y divide-border overflow-y-auto text-sm">
              {selection.map(({ cell, price }) => (
                <li key={cellKey(cell)} className="flex items-baseline justify-between gap-3 py-2">
                  <span className="min-w-0 truncate"><span className="font-medium">{cell.storeName}</span> · {cell.title}</span>
                  <span className="shrink-0 tabular-nums">{formatCurrency(cell.price, cell.currency)} para {formatCurrency(price, cell.currency)}</span>
                </li>
              ))}
            </ul>
            <p className="mt-3 text-xs text-muted-foreground">O preço muda já na loja, em todas as variantes. Fica guardado o anterior, para o poder repor.</p>
            <div className="mt-3 flex justify-end gap-2">
              <button type="button" className={buttonCls} disabled={busy} onClick={() => setConfirming(false)}>Voltar</button>
              <button type="button" className="rounded-md bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50" disabled={busy} onClick={() => void apply()}>
                {busy ? "A alterar..." : "Alterar preços"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
