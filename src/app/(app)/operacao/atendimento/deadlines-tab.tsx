"use client";

import { useState } from "react";
import { ChevronRight } from "lucide-react";
import { CS_PHASES, CS_RULES, type CsAlert, type CsAlertKind, type CsAlertSummary } from "@/lib/cs-rules";
import { sinceLabel } from "@/lib/cs-types";

const KIND_LABEL: Record<CsAlertKind, string> = {
  pergunta: "Perguntas para si",
  sem_resposta: "Cliente sem resposta",
  promessa: "Prometemos notícias e ainda não demos",
  rotina_atrasada: "Respostas atrasadas",
  mia: "À espera da Mia",
  arquivar: "Por arquivar",
};
const KIND_ORDER: CsAlertKind[] = ["sem_resposta", "promessa", "rotina_atrasada", "mia", "arquivar"];

function AlertRow({ alert, now, onOpenCase }: { alert: CsAlert; now: number; onOpenCase: (id: string) => void }) {
  const text = (
    <span className="min-w-0 flex-1">
      <span className="flex flex-wrap items-baseline gap-x-2">
        <span className="font-medium">{alert.title}</span>
        <span className="text-xs text-muted-foreground" suppressHydrationWarning>
          {sinceLabel((now - Date.parse(alert.since)) / 3_600_000)}
        </span>
      </span>
      <span className="mt-0.5 block text-muted-foreground">{alert.detail}</span>
    </span>
  );
  if (!alert.caseId) return <li className="flex py-2.5 text-sm">{text}</li>;
  const id = alert.caseId;
  return (
    <li>
      <button
        type="button"
        onClick={() => onOpenCase(id)}
        className="flex w-full items-center gap-2 rounded-md py-2.5 text-left text-sm hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-accent"
      >
        {text}
        <ChevronRight aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
      </button>
    </li>
  );
}

/** «Prazos e alertas»: em cima só o que espera o Emanuel; o trabalho das rotinas fica fechado e não conta no separador. */
export function DeadlinesTab({ alerts, onOpenCase }: { alerts: CsAlertSummary; onOpenCase: (id: string) => void }) {
  const R = CS_RULES;
  const [now] = useState(() => Date.now());
  const { yours, routines, waitingCustomer } = alerts;
  return (
    <div className="space-y-4">
      <section className="rounded-lg border border-border bg-surface p-4">
        <h2 className="text-sm font-semibold">Precisa de si ({yours.length})</h2>
        {yours.length === 0 ? (
          <p className="mt-2 text-sm text-muted-foreground">Nada aqui à sua espera. O que falta decidir está em «Casos» e em «Mia».</p>
        ) : (
          <>
            <p className="mt-1 text-sm text-muted-foreground">Perguntas de casos que não aparecem em «Casos» como pendentes. Abra o caso para responder.</p>
            <ul className="mt-2 divide-y divide-border">
              {yours.map((a) => (
                <AlertRow key={a.id} alert={a} now={now} onOpenCase={onOpenCase} />
              ))}
            </ul>
          </>
        )}
      </section>

      <details className="rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer text-sm font-semibold">
          Com as rotinas ({routines.length}) <span className="font-normal text-muted-foreground">· não precisa de fazer nada</span>
        </summary>
        {routines.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Nada em atraso.</p>}
        {KIND_ORDER.map((k) => {
          const list = routines.filter((a) => a.kind === k);
          if (list.length === 0) return null;
          return (
            <div key={k} className="mt-4">
              <h3 className="text-[13px] font-medium text-muted-foreground">
                {KIND_LABEL[k]} ({list.length})
              </h3>
              <ul className="divide-y divide-border">
                {list.map((a) => (
                  <AlertRow key={a.id} alert={a} now={now} onOpenCase={onOpenCase} />
                ))}
              </ul>
            </div>
          );
        })}
      </details>

      <p className="px-1 text-sm text-muted-foreground">
        {waitingCustomer === 1 ? "Mais 1 caso está respondido e espera" : `Mais ${waitingCustomer} casos estão respondidos e esperam`} pelo cliente. Não contam como alertas.
      </p>

      <details className="rounded-lg border border-border bg-surface p-4">
        <summary className="cursor-pointer text-sm font-semibold">Prazos que usamos</summary>
        <ul className="mt-3 space-y-1 text-sm">
          <li>Resposta ao cliente: ideal {R.respostaIdealH} h, limite {R.respostaLimiteH} h.</li>
          <li>Notícias prometidas ao cliente: alerta ao fim de {R.promessaH} h.</li>
          <li>Mia sem resposta: alerta ao fim de {R.miaH} h.</li>
          <li>Sem mensagens há {R.arquivarDias} dias e nada pendente: a rotina arquiva.</li>
          <li>Reembolsos: decide sempre o Emanuel, caso a caso, nunca por contagem de dias.</li>
        </ul>
        <dl className="mt-4 divide-y divide-border text-sm">
          {CS_PHASES.map((p) => (
            <div key={p.fase} className="py-2.5 sm:grid sm:grid-cols-[12rem_1fr] sm:gap-4">
              <dt className="font-medium">{p.fase}</dt>
              <dd>
                <span className="block">{p.prazo}</span>
                <span className="block text-muted-foreground">{p.acao}</span>
              </dd>
            </div>
          ))}
        </dl>
      </details>
    </div>
  );
}
