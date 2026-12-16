"use client";

import { createContext, useCallback, useContext, useMemo, useState } from "react";

/** until: última mensagem importada; interpretedUntil: última mensagem da Mia que a rotina da RivaSylt já leu e interpretou. */
export type MiaCoverageView = { until: string | null; importedAt: string | null; interpretedUntil: string | null };

/** Há conversa importada que nenhuma rotina leu ainda: a mensagem para a Mia pode lembrar coisas já respondidas. */
export function miaUninterpreted(c: MiaCoverageView): boolean {
  if (!c.until) return false;
  if (!c.interpretedUntil) return true;
  return new Date(c.until).getTime() > new Date(c.interpretedUntil).getTime();
}

export const MIA_ROUTINE_HINT =
  "Há mensagens da Mia importadas que a rotina ainda não leu. Quem as lê é a «Rotina horária Customer Service: RivaSylt», que corre de hora a hora ao minuto 05 (para não esperar, peça ao Claude no chat do projeto para a lançar já). Só copie depois de ela correr: até lá, a mensagem pode repetir pedidos que a Mia já respondeu e não traz as respostas aos clientes.";

const fmt = (d: Date) =>
  d.toLocaleString("pt-PT", {
    timeZone: "Europe/Lisbon",
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

const GuardContext = createContext<(onConfirm: () => void) => void>((onConfirm) => onConfirm());
const CoverageContext = createContext<MiaCoverageView>({ until: null, importedAt: null, interpretedUntil: null });

export function useMiaCoverage() {
  return useContext(CoverageContext);
}

/** Antes de copiar qualquer mensagem à Mia, pede confirmação e mostra até quando a conversa está importada. */
export function useConfirmMiaSend() {
  return useContext(GuardContext);
}

export function MiaSendGuard({ coverage, children }: { coverage: MiaCoverageView; children: React.ReactNode }) {
  const [open, setOpen] = useState<{ run: () => void; now: Date } | null>(null);
  const ask = useCallback((run: () => void) => setOpen({ run, now: new Date() }), []);
  const value = useMemo(() => ask, [ask]);

  const until = coverage.until ? new Date(coverage.until) : null;
  const importedAt = coverage.importedAt ? new Date(coverage.importedAt) : null;
  const hours = until && open ? Math.floor((open.now.getTime() - until.getTime()) / 3_600_000) : null;
  const old = hours != null && hours >= 3;
  const uninterpreted = miaUninterpreted(coverage);

  return (
    <GuardContext.Provider value={value}>
      <CoverageContext.Provider value={coverage}>{children}</CoverageContext.Provider>
      {open && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4" onClick={() => setOpen(null)}>
          <div
            role="dialog"
            aria-modal="true"
            className="w-full max-w-md space-y-3 rounded-lg border border-border bg-surface p-5"
            onClick={(e) => e.stopPropagation()}
          >
            <h2 className="text-lg font-semibold">Tem a certeza que quer enviar?</h2>
            <p className="text-sm">
              {until ? (
                <>
                  A última mensagem da conversa com a Mia que importámos é de <strong>{fmt(until)}</strong>
                  {hours != null && hours >= 1 ? ` (há ${hours} h)` : ""}.
                </>
              ) : (
                <>Ainda não foi importada nenhuma conversa com a Mia.</>
              )}
            </p>
            {importedAt && <p className="text-sm text-muted-foreground">Importada na app em {fmt(importedAt)}.</p>}
            <p className="text-sm text-muted-foreground">Agora, na app, são {fmt(open.now)}.</p>
            <p className={old || !until ? "text-sm font-medium text-negative" : "text-sm"}>
              A mensagem pode estar desatualizada: a Mia pode já ter respondido ou enviado faturas depois desta hora.
              Importe primeiro a conversa mais recente, se não tiver a certeza.
            </p>
            {uninterpreted && (
              <p className="rounded-md border border-negative/40 p-2 text-sm font-medium text-negative">
                {MIA_ROUTINE_HINT}
                {coverage.interpretedUntil ? ` A rotina leu até ${fmt(new Date(coverage.interpretedUntil))}.` : ""}
              </p>
            )}
            <div className="flex justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setOpen(null)}
                className="rounded-lg border border-border px-3 py-1.5 text-sm"
              >
                Cancelar
              </button>
              <button
                type="button"
                onClick={() => {
                  const run = open.run;
                  setOpen(null);
                  run();
                }}
                className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground"
              >
                Sim, copiar a mensagem
              </button>
            </div>
          </div>
        </div>
      )}
    </GuardContext.Provider>
  );
}
