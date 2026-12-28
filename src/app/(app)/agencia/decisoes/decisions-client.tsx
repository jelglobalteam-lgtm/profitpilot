"use client";

import { useState } from "react";
import { approveDecisionsAction, evaluateNowAction, rejectDecisionsAction } from "@/app/(app)/agencia/actions";
import { Badge, PageTitle, Result, card, dayText, intText, moneyText, primary, roasText, secondary, useAction, whenText } from "@/app/(app)/agencia/ui";
import { Sensitive } from "@/components/privacy-mode";
import type { AgencyAccess, AgencyStoreView, DecisionView } from "@/lib/agency/views";
import { RULES } from "@/lib/agency/rules-core";
import { MODE_INFO } from "@/lib/agency/states";
import { cn } from "@/lib/utils";

const STATUS: Record<DecisionView["status"], { label: string; tone: "neutral" | "good" | "bad" | "warn" | "accent" }> = {
  simulated: { label: "Simulação", tone: "neutral" },
  proposed: { label: "À espera", tone: "accent" },
  approved: { label: "Aprovada", tone: "accent" },
  executing: { label: "A fazer", tone: "accent" },
  done: { label: "Feita", tone: "good" },
  failed: { label: "Não feita", tone: "bad" },
  unconfirmed: { label: "Por confirmar", tone: "warn" },
  rejected: { label: "Recusada", tone: "neutral" },
  expired: { label: "Passou o prazo", tone: "neutral" },
};

const TITLE = { raise: "Subir", cut: "Cortar", pause: "Pausar", resume: "Retomar" } as const;

function Move({ d }: { d: DecisionView }) {
  if (d.action === "pause") return <Sensitive>{moneyText(d.before, d.currency)} por dia → parada</Sensitive>;
  if (d.action === "resume") return <Sensitive>parada → {moneyText(d.after, d.currency)} por dia</Sensitive>;
  const pct = d.before && d.after ? Math.round((d.after / d.before - 1) * 100) : 0;
  return (
    <Sensitive>
      {moneyText(d.before, d.currency)} → {moneyText(d.after, d.currency)} por dia ({pct > 0 ? "+" : "−"}{Math.abs(pct)}%)
    </Sensitive>
  );
}

function DecisionCard({ d, access, run, pending }: { d: DecisionView; access: AgencyAccess; run: (fn: () => Promise<Awaited<ReturnType<typeof approveDecisionsAction>>>) => void; pending: boolean }) {
  return (
    <li className={cn(card, "space-y-3")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <p className="text-xs text-muted-foreground"><Sensitive>{d.storeName}</Sensitive></p>
          <p className="mt-0.5 font-medium break-words">{TITLE[d.action]} <Sensitive>{d.campaignName}</Sensitive></p>
        </div>
        <p className={cn("text-lg font-semibold tabular-nums", d.action === "raise" || d.action === "resume" ? "text-accent" : "text-negative")}><Move d={d} /></p>
      </div>
      <p className="text-sm">{d.reason}</p>
      {d.numbers && (
        <p className="text-xs text-muted-foreground tabular-nums">
          <Sensitive>
            Últimos 3 dias: {moneyText(d.numbers.spend3, d.currency)} gastos, {intText(d.numbers.sales3)} vendas, ROAS {roasText(d.numbers.roas3)}. {d.numbers.ageDays >= 30 ? "Mais de 30 dias" : `${d.numbers.ageDays} dias`} de campanha.
          </Sensitive>
        </p>
      )}
      {access.isOwner && (
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={pending || !access.writesOn} onClick={() => run(() => approveDecisionsAction([d.id]))} className={primary}>
            {TITLE[d.action]} no Google
          </button>
          <button type="button" disabled={pending} onClick={() => run(() => rejectDecisionsAction([d.id]))} className={secondary}>
            Recusar
          </button>
        </div>
      )}
    </li>
  );
}

const p = (n: number) => `${Math.round(Math.abs(n - 1) * 100)}%`;

function Rules({ store }: { store: AgencyStoreView | null }) {
  const min = store?.breakeven ?? null;
  const at = (f: number) => (min ? roasText(min * f) : `${Math.round(f * 100)}% do mínimo`);
  const rows = [
    ["Esperar", `Nos primeiros ${RULES.windowDays} dias completos não se mexe.`],
    ["Subir", `+${p(RULES.raiseFactor)}, com ROAS de ${at(RULES.raiseMargin)} ou mais em ${RULES.windowDays} dias, ${RULES.minSalesToRaise} vendas ou mais e a loja inteira acima do mínimo. Só em Scale on e com ${RULES.daysBetweenChanges} dias entre mudanças.`],
    ["Cortar", `−${p(RULES.firstCut)}, sem vendas ou com ROAS abaixo de ${at(RULES.cutBelow)} em ${RULES.windowDays} dias. Se continuar mal, −${p(RULES.nextCut)}.`],
    ["Pausar", `A partir do dia ${RULES.pauseFromDay}, com ${RULES.pauseSpendTimes} orçamentos iniciais gastos em ${RULES.pauseWindowDays} dias e ROAS abaixo de ${at(RULES.pauseBelow)}.`],
    ["Não mexer", "Se faltarem dados, se o orçamento for partilhado ou se passar um teto."],
  ];
  return (
    <details className={card}>
      <summary className="cursor-pointer font-semibold">Regras em vigor</summary>
      <dl className="mt-4 space-y-3 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="grid gap-1 sm:grid-cols-[7rem_1fr]">
            <dt className="font-medium">{k}</dt>
            <dd className="text-muted-foreground">{v}</dd>
          </div>
        ))}
      </dl>
      <p className="mt-4 text-xs text-muted-foreground">Contam só dias terminados, no fuso da conta Google. O ROAS aqui é o que o Google atribui a cada campanha.</p>
    </details>
  );
}

export function DecisionsClient({ stores, store, decisions, access }: { stores: AgencyStoreView[]; store: AgencyStoreView | null; decisions: DecisionView[]; access: AgencyAccess }) {
  const { pending, result, run } = useAction();
  const [all, setAll] = useState(false);
  const open = decisions.filter((d) => d.status === "proposed");
  const check = decisions.filter((d) => d.toCheck);
  const past = decisions.filter((d) => d.status !== "proposed");
  // «Pause» e «Kill» param a loja toda: responde-se de uma vez.
  const stops = open.filter((d) => d.byState && d.action === "pause");
  const on = stores.filter((s) => s.enrolled);
  const errors = on.filter((s) => s.checkError);

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <PageTitle
        title="Decisões"
        sub={store ? <Sensitive>{store.name}</Sensitive> : "Todas as lojas"}
        badge={store && <Badge tone={store.enrolled ? "accent" : "neutral"}>{MODE_INFO[store.mode].label}</Badge>}
        side={
          store?.enrolled && access.isOwner ? (
            <button type="button" disabled={pending} onClick={() => run(() => evaluateNowAction(store.id))} className={secondary}>
              {pending ? "A trabalhar…" : "Ver campanhas agora"}
            </button>
          ) : undefined
        }
      />

      {open.length > 0 && !access.writesOn && (
        <p className="rounded-2xl border border-warning/50 bg-warning/10 p-4 text-sm">As alterações no Google estão desligadas na app. Pode recusar, mas não aprovar.</p>
      )}
      {check.length > 0 && (
        <p className="rounded-2xl border border-warning/50 bg-warning/10 p-4 text-sm">
          {check.length === 1 ? "Uma mudança ficou" : `${check.length} mudanças ficaram`} por confirmar. Veja na conta Google se {check.length === 1 ? "está feita" : "estão feitas"}: a app não repete sozinha.
        </p>
      )}
      {errors.map((s) => (
        <p key={s.id} className="rounded-2xl border border-negative/40 bg-negative/10 p-4 text-sm">
          <Sensitive className="font-medium">{s.name}</Sensitive>: a última leitura falhou. {s.checkError}
        </p>
      ))}
      <Result result={result} />

      {open.length === 0 ? (
        <section className={card}>
          <h2 className="font-semibold">Nada à espera de resposta</h2>
          <p className="mt-1 text-sm text-muted-foreground">
            {on.length === 0
              ? "A Agência está desligada. Não lê o Google nem mexe em campanhas até se ligar uma loja em Definições da loja."
              : store?.enrolled && store.checkedAt
                ? `Campanhas vistas a ${whenText(store.checkedAt)}. A próxima leitura é amanhã de manhã.`
                : "As campanhas são vistas todos os dias de manhã."}
          </p>
        </section>
      ) : (
        <>
          {access.isOwner && stops.length > 1 && (
            <div className={cn(card, "flex flex-wrap items-center justify-between gap-3")}>
              <p className="text-sm font-medium">{stops.length} campanhas para pausar pelo estado da loja.</p>
              <button type="button" disabled={pending || !access.writesOn} onClick={() => run(() => approveDecisionsAction(stops.map((d) => d.id)))} className={primary}>
                Pausar as {stops.length}
              </button>
            </div>
          )}
          <ul className="space-y-3">
            {open.map((d) => (
              <DecisionCard key={d.id} d={d} access={access} run={run} pending={pending} />
            ))}
          </ul>
          {!access.isOwner && <p className="text-sm text-muted-foreground">Só o proprietário aprova ou recusa.</p>}
        </>
      )}

      <Rules store={store} />

      {past.length > 0 && (
        <section className={cn(card, "px-0 sm:px-0")}>
          <h2 className="px-4 font-semibold sm:px-6">Histórico</h2>
          <ul className="mt-2 divide-y divide-border">
            {(all ? past : past.slice(0, 15)).map((d) => (
              <li key={d.id} className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1 px-4 py-3 text-sm sm:px-6">
                <div className="min-w-0 flex-1">
                  <p className="font-medium break-words">{TITLE[d.action]} <Sensitive>{d.campaignName}</Sensitive></p>
                  <p className="text-xs text-muted-foreground">
                    {dayText(d.dateKey)}, <Sensitive>{d.storeName}</Sensitive>{d.decidedBy && `, por ${d.decidedBy}`}. {d.reason}
                  </p>
                  {d.error && <p className="mt-1 text-xs text-negative">{d.error}</p>}
                </div>
                <div className="flex items-center gap-3 tabular-nums">
                  <Move d={d} />
                  <Badge tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Badge>
                </div>
              </li>
            ))}
          </ul>
          {!all && past.length > 15 && (
            <button type="button" onClick={() => setAll(true)} className={cn(secondary, "mx-4 mt-3 sm:mx-6")}>
              Ver as {past.length}
            </button>
          )}
        </section>
      )}
    </div>
  );
}
