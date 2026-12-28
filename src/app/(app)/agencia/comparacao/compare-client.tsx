"use client";

import { useState } from "react";
import { evaluateNowAction } from "@/app/(app)/agencia/actions";
import { Badge, PageTitle, PickStore, Result, card, dayText, moneyText, pill, roasText, secondary, useAction, whenText } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import { compareSummary, type CompareKind, type CompareRow, type Move } from "@/lib/agency/compare-core";
import type { AgencyAccess, AgencyStoreView, ComparisonView } from "@/lib/agency/views";
import { MODE_INFO } from "@/lib/agency/states";
import { cn } from "@/lib/utils";

const KIND: Record<CompareKind, { label: string; tone: "neutral" | "good" | "bad" | "warn" | "accent" }> = {
  same: { label: "Igual", tone: "good" },
  agencyOnly: { label: "Só na conta", tone: "warn" },
  appOnly: { label: "Só a app", tone: "accent" },
  opposite: { label: "Ao contrário", tone: "bad" },
  open: { label: "Muito recente", tone: "neutral" },
};
const TITLE = { raise: "Subir", cut: "Cortar", pause: "Pausar" } as const;
const FILTERS = [
  { id: "all", label: "Todas" },
  { id: "differ", label: "Diferentes" },
  { id: "same", label: "Iguais" },
] as const;
type Filter = (typeof FILTERS)[number]["id"];
/** Com menos do que isto, uma percentagem engana. */
const ENOUGH = 10;

function MoveText({ m, currency }: { m: Move; currency: string }) {
  if (m.action === "pause") return <>Pausar</>;
  const pct = m.before && m.after ? Math.round((m.after / m.before - 1) * 100) : null;
  return (
    <>
      {TITLE[m.action]}
      {pct !== null && ` ${pct > 0 ? "+" : "−"}${Math.abs(pct)}%`}
      <span className="block text-xs font-normal text-muted-foreground tabular-nums">
        <Sensitive>{moneyText(m.before, currency)} → {moneyText(m.after, currency)}</Sensitive>
      </span>
    </>
  );
}

function after(r: CompareRow) {
  if (r.kind === "open") return "Ainda sem 3 dias para avaliar.";
  if (r.roasAfter === null) return r.agency?.action === "pause" ? "Parada: não há dias seguintes para avaliar." : "Ainda sem 3 dias com gasto para avaliar.";
  const next = `ROAS nos 3 dias seguintes: ${roasText(r.roasAfter)}.`;
  if (!r.better) return next;
  return `${next} ${r.better === "app" ? "A app tinha razão." : r.agency ? "A mudança na conta foi a certa." : "Não mexer foi o certo."}`;
}

function Row({ r, currency }: { r: CompareRow; currency: string }) {
  return (
    <li className="space-y-3 px-4 py-4 text-sm sm:px-6">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <p className="font-medium break-words"><Sensitive>{r.campaignName}</Sensitive></p>
          <p className="text-xs text-muted-foreground tabular-nums">{dayText(r.dateKey)}, ROAS dos 3 dias anteriores: {roasText(r.roasBefore)}</p>
        </div>
        <Badge tone={KIND[r.kind].tone}>{KIND[r.kind].label}</Badge>
      </div>
      <dl className="grid grid-cols-2 gap-3">
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">Na conta</dt>
          <dd className="mt-0.5 font-medium">{r.agency ? <MoveText m={r.agency} currency={currency} /> : r.kind === "open" ? "Nada, por agora" : "Não mexeram"}</dd>
          {r.by && <dd className="mt-0.5 text-xs text-muted-foreground break-all"><Sensitive>{r.by}</Sensitive></dd>}
        </div>
        <div className="min-w-0">
          <dt className="text-xs text-muted-foreground">A app</dt>
          <dd className="mt-0.5 font-medium">{r.app ? <MoveText m={r.app} currency={currency} /> : "Esperar"}</dd>
          {r.appSince && <dd className="mt-0.5 text-xs text-muted-foreground">Já o dizia a {dayText(r.appSince)}</dd>}
        </div>
      </dl>
      <p className="text-xs text-muted-foreground">{r.appReason && `App: ${r.appReason} `}{after(r)}</p>
    </li>
  );
}

export function CompareClient({ stores, store, rows, readAt, from, error, currency, breakeven, access }: ComparisonView & { stores: AgencyStoreView[]; access: AgencyAccess }) {
  const { pending, result, run } = useAction();
  const [filter, setFilter] = useState<Filter>("all");
  const [author, setAuthor] = useState("");
  const [all, setAll] = useState(false);

  if (!store)
    return (
      <div className="mx-auto max-w-4xl space-y-4">
        <PageTitle title="Comparação" sub="O que se fez na conta Google e o que a app faria" />
        <PickStore stores={stores} text="Escolha a loja" />
      </div>
    );

  const authors = [...new Set(rows.map((r) => r.by).filter(Boolean))].sort();
  const mine = author ? rows.filter((r) => !r.agency || r.by === author) : rows;
  const s = compareSummary(mine);
  const shown = mine.filter((r) => filter === "all" || (filter === "same") === (r.kind === "same"));
  const differ = s.total - s.same;
  const tiles = [
    { label: "Iguais", value: s.same, help: "A app decidia o mesmo, até 2 dias antes" },
    { label: "Só na conta", value: s.agencyOnly, help: "Mexeram e a app esperava" },
    { label: "Só a app", value: s.appOnly, help: "A app mexia e não mexeram" },
    { label: "Ao contrário", value: s.opposite, help: "Um subia e o outro baixava" },
  ];

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageTitle
        title="Comparação"
        sub={<><Sensitive>{store.name}</Sensitive>{readAt && <>, {dayText(from)} até hoje. Conta lida a {whenText(readAt)}</>}</>}
        badge={<Badge tone={store.enrolled ? "accent" : "neutral"}>{MODE_INFO[store.mode].label}</Badge>}
        side={
          store.enrolled && access.isOwner ? (
            <button type="button" disabled={pending} onClick={() => run(() => evaluateNowAction(store.id))} className={secondary}>
              {pending ? "A ler…" : "Ver campanhas agora"}
            </button>
          ) : undefined
        }
      />
      <Result result={result} />
      {error && <p className="rounded-2xl border border-negative/40 bg-negative/10 p-4 text-sm">O histórico da conta não abriu na última leitura. {readAt && "Os números são da leitura anterior. "}{error}</p>}

      {!readAt || !breakeven ? (
        <section className={card}>
          <h2 className="font-semibold">Ainda não há nada para comparar</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {!store.enrolled ? "Ponha a loja em Simular, em Definições da loja. A app lê a conta e compara os últimos 30 dias, sem alterar nada." : !breakeven ? "Falta o ROAS mínimo da loja, em Definições da loja." : "A conta é lida amanhã de manhã. O proprietário também a pode ler já, no botão acima."}
          </p>
        </section>
      ) : (
        <>
          <section className={card}>
            <h2 className="text-sm text-muted-foreground">Decisões em que a app e a conta coincidem</h2>
            {s.total === 0 ? (
              <p className="mt-1 text-xl font-semibold">Ninguém mexeu nas campanhas neste período</p>
            ) : (
              <p className="mt-1 text-4xl font-semibold tracking-tight tabular-nums sm:text-5xl">
                {s.same} <span className="text-xl font-medium text-muted-foreground">de {s.total}{s.total >= ENOUGH && ` (${Math.round((s.same / s.total) * 100)}%)`}</span>
              </p>
            )}
            {s.total > 0 && s.total < ENOUGH && <p className="mt-2 text-sm text-muted-foreground">Ainda são poucas decisões para tirar conclusões.</p>}
            {differ > 0 && (
              <p className="mt-3 text-sm">
                {differ === 1 ? "Na que não coincide" : `Nas ${differ} que não coincidem`}, os 3 dias seguintes deram razão à app em <strong className="tabular-nums">{s.appBetter}</strong> e à conta em <strong className="tabular-nums">{s.agencyBetter}</strong>.
                {s.unknown > 0 && ` ${s.unknown === 1 ? "Uma não se consegue" : `${s.unknown} não se conseguem`} avaliar.`}
              </p>
            )}
            <dl className="mt-5 grid grid-cols-2 gap-2 sm:grid-cols-4 sm:gap-3">
              {tiles.map((t) => (
                <div key={t.label} className="rounded-xl border border-border p-3">
                  <dt className="text-xs text-muted-foreground">{t.label}</dt>
                  <dd className="mt-1 text-2xl font-semibold tabular-nums">{t.value}</dd>
                  <dd className="mt-1 text-xs text-muted-foreground">{t.help}</dd>
                </div>
              ))}
            </dl>
          </section>

          {authors.length > 1 && (
            <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Quem mexeu na conta">
              {["", ...authors].map((a) => (
                <button key={a} type="button" aria-pressed={author === a} onClick={() => setAuthor(a)} className={cn(pill, "max-w-full", author === a ? "bg-foreground text-background" : "border border-border hover:bg-muted")}>
                  {a ? <Sensitive className="truncate">{a}</Sensitive> : "Toda a gente"}
                </button>
              ))}
            </div>
          )}

          {mine.length > 0 && (
            <section className={cn(card, "px-0 sm:px-0")}>
              <div className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6">
                <h2 className="font-semibold">Decisão a decisão</h2>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Mostrar">
                  {FILTERS.map((f) => (
                    <button key={f.id} type="button" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)} className={cn(pill, filter === f.id ? "bg-foreground text-background" : "border border-border hover:bg-muted")}>
                      {f.label}
                    </button>
                  ))}
                </div>
              </div>
              {shown.length === 0 ? (
                <p className="px-4 pt-4 text-sm text-muted-foreground sm:px-6">Nenhuma decisão deste tipo.</p>
              ) : (
                <ul className="mt-2 divide-y divide-border">
                  {(all ? shown : shown.slice(0, 20)).map((r) => <Row key={r.id} r={r} currency={currency} />)}
                </ul>
              )}
              {!all && shown.length > 20 && (
                <button type="button" onClick={() => setAll(true)} className={cn(secondary, "mx-4 mt-3 sm:mx-6")}>Ver as {shown.length}</button>
              )}
            </section>
          )}

          <details className={card}>
            <summary className="cursor-pointer font-semibold">Como se compara</summary>
            <ul className="mt-3 list-disc space-y-2 pl-5 text-sm text-muted-foreground">
              <li>A app aplica as regras de hoje a cada um dos últimos 30 dias, com os orçamentos que a conta tinha nesse dia e em Scale on. Se mudar o ROAS mínimo ou os tetos, a comparação muda também.</li>
              <li>«Na conta» é tudo o que ficou no histórico do Google, venha da agência ou de outra pessoa. Campanhas acabadas de criar, voltadas a ligar ou já apagadas não entram.</li>
              <li>Cortar e pausar contam como a mesma decisão: gastar menos.</li>
              <li>As vendas são as que o Google conhece agora. No próprio dia podiam ser menos, por isso a app parte com alguma vantagem.</li>
              <li>«Tinha razão» compara o ROAS dos 3 dias seguintes com o mínimo de {roasText(breakeven)}. É um indício, não uma prova.</li>
            </ul>
          </details>
        </>
      )}
    </div>
  );
}
