"use client";

import { useId, useState, useTransition } from "react";
import { saveLaunchKeyAction, setLaunchEnabledAction, type AutomationResult } from "@/app/(app)/definicoes/automation-actions";
import { useUnsavedText } from "@/components/unsaved-text";
import type { RoutineView } from "@/lib/automations";
import { cn } from "@/lib/utils";

const btn = "rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-60";
const field = "mt-1 w-full rounded-lg border border-border bg-background px-3 py-2 text-sm";
const LOST = { error: "Sem ligação: não ficou confirmado. Atualize a página para ver o estado." };

/** Quem lança a tarefa do Claude: o Claude, pelo horário de lá, ou a app. Só para o proprietário. */
export function LaunchPanel({ routine, label, launch }: { routine: string; label: string; launch: NonNullable<RoutineView["launch"]> }) {
  const [editing, setEditing] = useState(false);
  const [url, setUrl] = useState("");
  const [token, setToken] = useState("");
  const [noSchedule, setNoSchedule] = useState(false);
  const [returning, setReturning] = useState(false);
  const [result, setResult] = useState<AutomationResult>({});
  const [pending, start] = useTransition();
  const id = useId();
  const byApp = launch.by === "app";
  const { onEvent, ifWork } = launch;
  const certain = ifWork?.inClaude;
  const twice = certain
    ? `No Claude, esta tarefa ficou marcada só para as ${certain}. Com as outras horas lá, corria a dobrar.`
    : "Esta tarefa já não tem horário no Claude. Com os dois ligados, corria a dobrar.";
  const byAppText = certain
    ? `A das ${certain} continua marcada no Claude e corre sempre, mesmo que a app falhe. Nas outras horas, a app só a lança se houver trabalho.`
    : `${ifWork ? "Só arranca se houver trabalho. " : ""}Parada, não arranca e não gasta uso. Arranca normalmente até 15 minutos depois da hora marcada.`;
  useUnsavedText(Boolean(url || token));

  const run = (action: () => Promise<AutomationResult>, done: () => void) =>
    start(async () => {
      const out = await action().catch(() => LOST);
      setResult(out);
      if (!out.error) done();
    });

  const save = (e: React.FormEvent) => {
    e.preventDefault();
    run(
      () => saveLaunchKeyAction(routine, url, token),
      () => {
        setUrl("");
        setToken("");
        setEditing(false);
      },
    );
  };

  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-3">
      <div>
        <h3 className="font-medium">{onEvent ? (byApp ? "Ligada" : "Por ligar") : byApp ? (certain ? "Quem a lança: o Claude e a app" : "Quem a lança: a app") : "Quem a lança: o Claude"}</h3>
        <p className="mt-1 text-muted-foreground">
          {onEvent
            ? byApp
              ? `Arranca quando ${onEvent}. Parada, não arranca e não gasta uso.${launch.last ? ` Último arranque: ${launch.last}.` : ""}`
              : launch.hasKey
                ? "A chave está guardada. Falta ligar."
                : "Falta guardar a chave da tarefa do Claude."
            : byApp
            ? `${byAppText}${launch.last ? ` Último arranque: ${launch.last}.` : ""}`
            : launch.hasKey
              ? "A chave está guardada, mas a app ainda não a lança: só corre se tiver horário no Claude."
              : "Arranca pelo horário do Claude, mesmo parada aqui. Para parada não gastar uso, tem de ser a app a lançá-la."}
        </p>
        {launch.problem && <p className="mt-1 text-negative">{launch.problem}</p>}
      </div>

      {editing ? (
        <form onSubmit={save} className="space-y-3">
          <p>
            Abra{" "}
            <a href="https://claude.ai/code/routines" target="_blank" rel="noreferrer" className="font-medium text-accent hover:underline">
              as tarefas no Claude
            </a>
            , edite a tarefa e, em «Trigger», escolha + e API. Copie de lá os dois valores.
          </p>
          <div>
            <label htmlFor={`${id}-url`} className="font-medium">
              Endereço (Fire URL)
            </label>
            <input id={`${id}-url`} name="fire-url" type="url" value={url} onChange={(e) => setUrl(e.target.value)} required autoComplete="off" spellCheck={false} placeholder="https://api.anthropic.com/…/fire" className={field} />
          </div>
          <div>
            <label htmlFor={`${id}-token`} className="font-medium">
              Chave (Token)
            </label>
            <input id={`${id}-token`} name="fire-token" type="password" value={token} onChange={(e) => setToken(e.target.value)} required autoComplete="off" spellCheck={false} placeholder="sk-ant-…" className={field} />
            <p className="mt-1 text-xs text-muted-foreground">Fica encriptada. Só serve para lançar esta tarefa.</p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button type="submit" disabled={pending} className={cn(btn, "bg-accent text-accent-foreground hover:opacity-90")}>
              {pending ? "A guardar…" : "Guardar a chave"}
            </button>
            <button
              type="button"
              disabled={pending}
              onClick={() => {
                setEditing(false);
                setUrl("");
                setToken("");
              }}
              className={cn(btn, "border border-border hover:bg-muted")}
            >
              Voltar
            </button>
          </div>
        </form>
      ) : (
        <>
          {!byApp && launch.hasKey && !onEvent && (
            <label className="flex items-start gap-2 py-1">
              <input type="checkbox" name="sem-horario" checked={noSchedule} onChange={(e) => setNoSchedule(e.target.checked)} className="mt-0.5 h-4 w-4" />
              <span>{twice}</span>
            </label>
          )}
          {returning && <p>{onEvent ? `Desligar «${label}»? A tarefa deixa de arrancar.` : `Devolver «${label}» ao Claude? ${certain ? `Tem de pôr lá todas as horas outra vez, ou só corre às ${certain}.` : "Tem de pôr lá o horário outra vez, ou ela não volta a correr."}`}</p>}
          <div className="flex flex-wrap gap-2">
            {!byApp && launch.hasKey && (
              <button
                type="button"
                disabled={pending || (!noSchedule && !onEvent)}
                onClick={() => run(() => setLaunchEnabledAction(routine, true), () => setNoSchedule(false))}
                className={cn(btn, "bg-accent text-accent-foreground hover:opacity-90")}
              >
                {pending ? "Um momento…" : onEvent ? "Ligar" : "Passar para a app"}
              </button>
            )}
            {byApp && (
              <button
                type="button"
                disabled={pending}
                onClick={() => (returning ? run(() => setLaunchEnabledAction(routine, false), () => setReturning(false)) : setReturning(true))}
                className={cn(btn, "border border-border hover:bg-muted")}
              >
                {pending ? "Um momento…" : returning ? (onEvent ? "Sim, desligar" : "Sim, devolver ao Claude") : onEvent ? "Desligar" : "Devolver ao Claude"}
              </button>
            )}
            {returning ? (
              <button type="button" disabled={pending} onClick={() => setReturning(false)} className={cn(btn, "border border-border hover:bg-muted")}>
                Voltar
              </button>
            ) : (
              <button
                type="button"
                disabled={pending}
                onClick={() => {
                  setResult({});
                  setEditing(true);
                }}
                className={cn(btn, "border border-border hover:bg-muted")}
              >
                {launch.hasKey ? "Mudar a chave" : "Pôr a chave"}
              </button>
            )}
          </div>
        </>
      )}

      <div aria-live="polite">
        {result.error && <p className="text-negative">{result.error}</p>}
        {result.message && <p className="text-muted-foreground">{result.message}</p>}
      </div>
    </div>
  );
}
