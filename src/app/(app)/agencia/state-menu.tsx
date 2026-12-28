"use client";

import { useEffect, useId, useRef, useState } from "react";
import { ChevronDown, Lock, X } from "lucide-react";
import { setStateAction } from "@/app/(app)/agencia/actions";
import { Result, dayText, field, primary, secondary, useAction } from "@/app/(app)/agencia/ui";
import type { AgencyStoreView } from "@/lib/agency/views";
import { AGENCY_STATES, STATE_INFO, stateNeedsOwner, type AgencyState } from "@/lib/agency/states";
import { cn } from "@/lib/utils";

const DOT: Record<AgencyState, string> = { scale_on: "bg-positive", maintain: "bg-accent", restricted: "bg-warning", pause: "bg-muted-foreground", kill: "bg-negative" };

/** Estado da loja: escolhe-se, lê-se o que muda, escreve-se uma nota e confirma-se. */
export function StateMenu({ store, canEdit, isOwner }: { store: AgencyStoreView; canEdit: boolean; isOwner: boolean }) {
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<AgencyState>(store.state);
  const [note, setNote] = useState("");
  const { pending, result, run, clear } = useAction();
  const box = useRef<HTMLDivElement>(null);
  const noteId = useId();
  const locked = store.suspended;

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => !box.current?.contains(e.target as Node) && setOpen(false);
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  return (
    <div ref={box} className="relative">
      <button
        type="button"
        disabled={!canEdit || locked}
        aria-expanded={open}
        title={locked ? "A conta Google está suspensa: o estado fica fechado até ela voltar." : undefined}
        onClick={() => {
          setPick(store.state);
          setNote("");
          clear();
          setOpen((v) => !v);
        }}
        className={cn(secondary, "bg-muted disabled:opacity-80")}
      >
        <span className={cn("h-2 w-2 rounded-full", DOT[store.state])} aria-hidden />
        {STATE_INFO[store.state].label}
        {locked ? <Lock className="h-3.5 w-3.5" aria-label="Fechado" /> : canEdit && <ChevronDown className="h-4 w-4" aria-hidden />}
      </button>
      {!open && result && !(result.ok && !result.message) && (
        <div className="absolute left-0 top-full z-20 mt-2 flex w-72 items-start gap-2 rounded-xl border border-border bg-surface p-3">
          <Result result={result} />
          <button type="button" aria-label="Fechar aviso" onClick={clear} className="-m-1 ml-auto grid h-8 w-8 shrink-0 place-items-center rounded-full hover:bg-muted">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {open && (
        <div className="absolute left-0 top-full z-30 mt-2 w-[min(22rem,calc(100vw-2rem))] rounded-2xl border border-border bg-surface p-3">
          {store.stateSince && (
            <p className="px-2 pb-2 text-xs text-muted-foreground">
              {STATE_INFO[store.state].label} desde {dayText(store.stateSince.slice(0, 10))}, por {store.stateBy}
            </p>
          )}
          <fieldset disabled={pending}>
            <legend className="sr-only">Estado da loja</legend>
            {AGENCY_STATES.map((s) => {
              const no = !isOwner && stateNeedsOwner(store.state, s);
              return (
                <label key={s} className={cn("flex cursor-pointer gap-3 rounded-xl p-2.5 has-focus-visible:ring-2 has-focus-visible:ring-accent/40", pick === s ? "bg-muted" : "hover:bg-muted/60", no && "cursor-not-allowed opacity-50")}>
                  <input type="radio" name="estado" className="sr-only" checked={pick === s} disabled={no} onChange={() => setPick(s)} />
                  <span className={cn("mt-1.5 h-2 w-2 shrink-0 rounded-full", DOT[s])} aria-hidden />
                  <span>
                    <span className="block text-sm font-medium">{STATE_INFO[s].label}</span>
                    {pick === s && <span className="mt-0.5 block text-xs text-muted-foreground">{STATE_INFO[s].help}</span>}
                    {no && <span className="block text-xs text-muted-foreground">Só o proprietário.</span>}
                  </span>
                </label>
              );
            })}
          </fieldset>
          {pick !== store.state && (
            <div className="space-y-3 p-2 pt-3">
              <label htmlFor={noteId} className="block text-sm font-medium">
                Porquê? (opcional)
              </label>
              <input id={noteId} name="note" autoComplete="off" value={note} maxLength={300} onChange={(e) => setNote(e.target.value)} className={field} />
              <button type="button" disabled={pending} className={cn(primary, "w-full")} onClick={() => run(() => setStateAction(store.id, pick, note), () => setOpen(false))}>
                {pending ? "A guardar…" : `Passar a ${STATE_INFO[pick].label}`}
              </button>
              <Result result={result} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
