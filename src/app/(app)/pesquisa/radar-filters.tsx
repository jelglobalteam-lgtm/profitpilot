"use client";

import { useRouter } from "next/navigation";
import { Plus, X } from "lucide-react";
import { useState, useTransition } from "react";
import { FILTER_KEYS, MAX_RESULTS, METHOD_KEYS, RADAR_FILTERS, RADAR_METHODS, type FilterKey } from "@/lib/radar/core";
import type { RadarView } from "@/lib/radar/suggestions";
import { cn } from "@/lib/utils";
import { saveFiltersAction } from "./radar-actions";

const input = "rounded-lg border border-border bg-surface px-3 py-2 text-sm outline-none focus:border-accent";
const secondary = "inline-flex items-center justify-center gap-1.5 rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted disabled:opacity-50";
const GROUPS = [["anuncios", "Anúncios da Meta"], ["lojas", "Lojas (Google e Trustpilot)"]] as const;

/** Os filtros da pesquisa: juntam-se, tiram-se e mudam de valor. Valem para o radar e para o Claude. */
export function RadarFilters({ view }: { view: RadarView }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [rows, setRows] = useState(() => FILTER_KEYS.flatMap((key) => (view.settings.filters[key] ? [{ key, value: String(view.settings.filters[key]) }] : [])));
  const [methods, setMethods] = useState(view.settings.methods);
  const [onlyClothes, setOnlyClothes] = useState(view.settings.onlyClothes);
  const [limit, setLimit] = useState(String(view.settings.limit));
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);
  const free = FILTER_KEYS.filter((k) => !rows.some((r) => r.key === k));
  const change = (work: () => void) => {
    setResult(null);
    work();
  };
  // Vazio não é zero: fica por preencher e o servidor recusa.
  const number = (v: string) => (v.trim() ? Number(v.replace(/[\s.](?=\d{3}(?!\d))/g, "").replace(",", ".")) : NaN);

  function save() {
    const bad = rows.find((r) => !Number.isFinite(number(r.value)));
    if (bad) return setResult({ ok: false, text: `${RADAR_FILTERS[bad.key].label}: escreva um número, ou tire o filtro.` });
    if (!Number.isFinite(number(limit))) return setResult({ ok: false, text: "Escreva o máximo de sugestões por pesquisa." });
    start(async () => {
      const r = await saveFiltersAction({ filters: rows.map((x) => ({ key: x.key, value: number(x.value) })), methods, onlyClothes, limit: number(limit) });
      setResult("error" in r && r.error ? { ok: false, text: r.error } : { ok: true, text: "Guardado. Vale a partir da próxima pesquisa." });
      router.refresh();
    });
  }

  return (
    <details className="rounded-lg border border-border bg-surface p-4">
      <summary className="cursor-pointer text-sm font-medium">Filtros e métodos da pesquisa</summary>
      <div className="mt-4 space-y-5">
        <label className="flex items-start gap-2 text-sm">
          <input type="checkbox" className="mt-1" checked={onlyClothes} onChange={(e) => change(() => setOnlyClothes(e.target.checked))} />
          <span>
            Só roupa, calçado, malas e lenços
            <span className="block text-xs text-muted-foreground">Pelas palavras dos anúncios e da loja. O que ficar de fora aparece por baixo da pesquisa.</span>
          </span>
        </label>
        {GROUPS.map(([where, title]) => {
          const mine = rows.filter((r) => RADAR_FILTERS[r.key].where === where);
          return (
            <fieldset key={where} className="space-y-2">
              <legend className="text-xs font-medium text-muted-foreground">{title}</legend>
              {!mine.length && <p className="text-sm text-muted-foreground">Sem filtros: não deixa nada de fora.</p>}
              {mine.map((r) => {
                const f = RADAR_FILTERS[r.key];
                return (
                  <div key={r.key} className="flex flex-wrap items-center gap-2">
                    <label htmlFor={`filtro-${r.key}`} className="min-w-0 basis-full text-sm sm:flex-1 sm:basis-0">
                      {f.label}
                      {f.hint && <span className="block text-xs text-muted-foreground">{f.hint}</span>}
                    </label>
                    <input id={`filtro-${r.key}`} className={cn(input, "w-32 tabular-nums")} inputMode="numeric" value={r.value} onChange={(e) => change(() => setRows(rows.map((x) => (x.key === r.key ? { ...x, value: e.target.value } : x))))} />
                    <span className="w-32 text-sm text-muted-foreground">{f.unit}</span>
                    <button type="button" className={cn(secondary, "px-2")} aria-label={`Tirar o filtro ${f.label}`} onClick={() => change(() => setRows(rows.filter((x) => x.key !== r.key)))}><X className="h-4 w-4" /></button>
                  </div>
                );
              })}
            </fieldset>
          );
        })}
        {free.length > 0 && (
          <label className="flex items-center gap-2 text-sm">
            <Plus className="h-4 w-4 text-muted-foreground" />
            <select className={cn(input, "min-w-0 flex-1 sm:flex-none")} aria-label="Juntar um filtro" value="" onChange={(e) => { const key = e.target.value as FilterKey; if (key) change(() => setRows([...rows, { key, value: String(RADAR_FILTERS[key].start) }])); }}>
              <option value="">Juntar um filtro…</option>
              {free.map((k) => <option key={k} value={k}>{RADAR_FILTERS[k].label}</option>)}
            </select>
          </label>
        )}
        <fieldset className="space-y-2">
          <legend className="text-xs font-medium text-muted-foreground">Métodos do radar, além das palavras e dos concorrentes</legend>
          {METHOD_KEYS.map((m) => (
            <label key={m} className="flex items-center gap-2 text-sm">
              <input type="checkbox" checked={methods.includes(m)} onChange={(e) => change(() => setMethods(e.target.checked ? [...methods, m] : methods.filter((x) => x !== m)))} />
              {RADAR_METHODS[m].label}
              <span className="text-xs text-muted-foreground">{RADAR_METHODS[m].path}</span>
            </label>
          ))}
        </fieldset>
        <label className="flex flex-wrap items-center gap-2 text-sm">
          Máximo de sugestões por pesquisa
          <input className={cn(input, "w-20 tabular-nums")} inputMode="numeric" value={limit} onChange={(e) => change(() => setLimit(e.target.value))} />
          <span className="text-xs text-muted-foreground">até {MAX_RESULTS}</span>
        </label>
        <button type="button" className={secondary} disabled={pending} onClick={save}>{pending ? "A guardar…" : "Guardar filtros"}</button>
        {result && <p role={result.ok ? "status" : "alert"} className={cn("text-sm", result.ok ? "text-positive" : "text-negative")}>{result.text}</p>}
      </div>
    </details>
  );
}
