"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { ChevronDown } from "lucide-react";
import { setAutomationsPausedAction, testWatchAction, type AutomationResult } from "@/app/(app)/definicoes/automation-actions";
import type { RoutineState, RoutineView } from "@/lib/automations";
import { cn } from "@/lib/utils";
import { LaunchPanel } from "./launch-panel";

const STATE: Record<RoutineState, { label: string; dot: string; tone: string }> = {
  ligada: { label: "Ligada", dot: "bg-positive", tone: "text-muted-foreground" },
  parada: { label: "Parada", dot: "bg-negative", tone: "font-medium text-negative" },
  atrasada: { label: "Não correu à hora", dot: "bg-warning", tone: "font-medium text-warning" },
  sem_arranque: { label: "Sem arranque confirmado", dot: "bg-negative", tone: "font-medium text-negative" },
  por_ligar: { label: "Por ligar", dot: "bg-muted-foreground", tone: "text-muted-foreground" },
  sem_registo: { label: "Ligada, ainda sem execuções", dot: "bg-positive", tone: "text-muted-foreground" },
};

const GRID = "md:grid md:grid-cols-[minmax(0,1fr)_5.5rem_4.5rem_8.5rem_9.5rem_6.5rem] md:gap-3";
const btn = "rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-60";

export function AutomationsClient({ routines, canStop }: { routines: RoutineView[]; canStop: boolean }) {
  const router = useRouter();
  // As horas são calculadas no servidor: a página atualiza-se sozinha enquanto está à vista.
  useEffect(() => {
    const t = setInterval(() => document.visibilityState === "visible" && router.refresh(), 60_000);
    return () => clearInterval(t);
  }, [router]);

  const count = (f: (r: RoutineView) => boolean) => routines.filter(f).length;
  const stopped = count((r) => r.state === "parada");
  const late = count((r) => r.state === "atrasada" || r.state === "sem_arranque");
  const errors = count((r) => Boolean(r.failed));
  const groups = [...new Set(routines.map((r) => r.group))];

  return (
    <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        {[
          { label: "Automações", value: routines.length, tone: "" },
          { label: "Paradas", value: stopped, tone: stopped ? "text-negative" : "" },
          { label: "Não correram à hora", value: late, tone: late ? "text-warning" : "" },
          { label: "Com erros", value: errors, tone: errors ? "text-negative" : "" },
        ].map((s) => (
          <div key={s.label} className="rounded-lg border border-border bg-surface p-3">
            <dt className="text-xs text-muted-foreground">{s.label}</dt>
            <dd className={cn("text-xl font-semibold tabular-nums", s.tone)}>{s.value}</dd>
          </div>
        ))}
      </dl>

      {groups.map((g) => (
        <section key={g} className="rounded-lg border border-border bg-surface">
          <div className={cn(GRID, "border-b border-border px-4 py-3 md:items-end")}>
            <h2 className="text-base font-semibold">{g}</h2>
            {["Com sucesso", "Com erro", "Última vez", "Próxima vez"].map((h, i) => (
              <span key={h} aria-hidden className={cn("hidden text-xs text-muted-foreground md:block", i < 2 && "text-right")}>
                {h}
              </span>
            ))}
          </div>
          <ul className="divide-y divide-border">
            {routines
              .filter((r) => r.group === g)
              .map((r) => (
                <Row key={r.key} r={r} canStop={canStop} />
              ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function Stat({ label, right, className, children }: { label: string; right?: boolean; className?: string; children: React.ReactNode }) {
  return (
    <div className={cn("min-w-0 text-sm", right && "md:text-right", className)}>
      <span className="block text-xs text-muted-foreground md:sr-only">{label}</span>
      {children}
    </div>
  );
}

function Row({ r, canStop }: { r: RoutineView; canStop: boolean }) {
  const [open, setOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<AutomationResult>({});
  const [pending, start] = useTransition();
  const box = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasConfirming = useRef(false);
  // O botão troca pela confirmação e vice-versa: quem usa o teclado não perde o sítio.
  useEffect(() => {
    if (confirming) box.current?.focus();
    else if (wasConfirming.current) trigger.current?.focus();
    wasConfirming.current = confirming;
  }, [confirming]);
  // A app não lê no Claude se a tarefa está ligada: diz quando isso se confirmou, em vez de o adivinhar.
  const inCloud = r.cloud !== null && (r.state === "ligada" || r.state === "sem_registo");
  const s = inCloud ? { ...STATE.ligada, label: r.cloud ? `Ligada, na nuvem (confirmado a ${r.cloud})` : "Ligada, na nuvem" } : STATE[r.state];
  const ownStop = r.paused && !r.paused.global;
  const panel = `rotina-${r.key}`;

  const run = () =>
    start(async () => {
      let out: AutomationResult;
      try {
        out = await setAutomationsPausedAction(!ownStop, r.key);
      } catch {
        out = { error: "Sem ligação: não ficou confirmado. Atualize a página para ver o estado." };
      }
      setResult(out);
      if (!out.error) setConfirming(false);
    });

  return (
    <li id={r.key} className="scroll-mt-20 px-4 py-3">
      <div className={cn(GRID, "md:items-center")}>
        <button
          type="button"
          onClick={() => setOpen(!open)}
          aria-expanded={open}
          aria-controls={panel}
          className="group flex w-full min-w-0 items-start justify-between gap-2 text-left"
        >
          <span className="min-w-0">
            <span className="block text-sm font-medium group-hover:underline">{r.label}</span>
            <span className={cn("mt-0.5 flex items-center gap-1.5 text-xs", s.tone)}>
              <span aria-hidden className={cn("h-2 w-2 shrink-0 rounded-full", s.dot)} />
              {r.paused?.global ? "Parada pelo «Parar tudo»" : s.label}
            </span>
          </span>
          <ChevronDown aria-hidden className={cn("mt-0.5 h-4 w-4 shrink-0 text-muted-foreground", open && "rotate-180")} />
        </button>

        <div className="mt-3 grid grid-cols-2 gap-3 md:mt-0 md:contents">
          <Stat label="Com sucesso" right className="tabular-nums">
            {r.ok ?? <NoRecord />}
          </Stat>
          <Stat label="Com erro" right className={cn("tabular-nums", r.failed && "font-semibold text-negative")}>
            {r.failed ?? <NoRecord />}
          </Stat>
          <Stat label="Última vez">{r.last}</Stat>
          <Stat label="Próxima vez">{r.next}</Stat>
        </div>

        <div className="mt-3 md:mt-0 md:text-right">
          {r.stop && canStop && !r.paused?.global && !confirming && (
            <button
              ref={trigger}
              type="button"
              onClick={() => {
                setResult({});
                setConfirming(true);
              }}
              aria-label={`${ownStop ? "Retomar" : "Parar"}: ${r.label}`}
              className={cn(
                "w-full rounded-lg border px-3 py-2 text-sm font-medium hover:bg-muted md:w-auto",
                ownStop ? "border-accent/40 text-accent" : "border-negative/40 text-negative",
              )}
            >
              {ownStop ? "Retomar" : "Parar"}
            </button>
          )}
          {!r.stop && r.noStop && (
            <a
              href={r.noStop.href}
              {...(r.noStop.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}
              aria-label={`${r.noStop.link}: ${r.label}`}
              className="text-sm font-medium text-accent hover:underline"
            >
              {r.noStop.href.startsWith("http") ? "No Claude" : "Abrir"}
            </a>
          )}
        </div>
      </div>

      {confirming && r.stop && (
        <div
          ref={box}
          tabIndex={-1}
          role="group"
          aria-label={`${ownStop ? "Retomar" : "Parar"}: ${r.label}`}
          className="mt-3 rounded-lg border border-border bg-background p-3 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
        >
          {ownStop ? (
            <p>Retomar «{r.label}»? {r.stop.resume}</p>
          ) : (
            <StopFacts stop={r.stop} />
          )}
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={run}
              disabled={pending}
              className={cn(btn, ownStop ? "bg-accent text-accent-foreground" : "bg-negative text-white", "hover:opacity-90")}
            >
              {pending ? "Um momento…" : ownStop ? "Sim, retomar" : "Sim, parar"}
            </button>
            <button type="button" onClick={() => setConfirming(false)} disabled={pending} className={cn(btn, "border border-border hover:bg-muted")}>
              Voltar
            </button>
          </div>
        </div>
      )}

      <div aria-live="polite">
        {result.error && <p className="mt-3 rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{result.error}</p>}
        {result.message && <p className="mt-3 text-sm text-muted-foreground">{result.message}</p>}
      </div>

      {open && (
        <div id={panel} className="mt-3 space-y-3 rounded-lg bg-muted/50 p-3 text-sm">
          <p>{r.does}</p>
          <p className="text-muted-foreground">
            {r.every}. {!r.records ? "Ainda não grava resultados aqui, por isso não há números." : r.ok === null ? "Ainda não há nenhuma execução registada." : `Conta: ${r.unit}.${r.failed === null ? " Os erros não ficam registados." : ""}`}
            {r.waiting > 0 && ` ${r.waiting} ${r.waiting === 1 ? "pronta" : "prontas"} a sair.`}
          </p>
          {r.cloud !== null && (
            <p>
              Corre na nuvem, no Claude: não precisa do seu computador ligado.
              {r.cloud && ` A app não consegue ler lá se está ligada. A ${r.cloud} confirmámos no Claude que estava.`}
            </p>
          )}
          {r.paused && <p className="text-negative">Parada {r.paused.text}.</p>}
          {r.stop && !confirming && <StopFacts stop={r.stop} />}
          {r.noStop && (
            <p>
              {r.noStop.text}{" "}
              <a
                href={r.noStop.href}
                {...(r.noStop.href.startsWith("http") ? { target: "_blank", rel: "noreferrer" } : {})}
                className="font-medium text-accent hover:underline"
              >
                {r.noStop.link}
              </a>
            </p>
          )}
          {canStop && r.key === "vigia" && <WatchTest off={r.state === "por_ligar"} />}
          {canStop && r.launch && <LaunchPanel routine={r.key} label={r.label} launch={r.launch} />}
          {r.log.length > 0 && (
            <div>
              <h3 className="text-xs text-muted-foreground">Últimas vezes</h3>
              <ul className="mt-1 space-y-1">
                {r.log.map((l, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="shrink-0 tabular-nums text-muted-foreground">{l.at}</span>
                    <span className={cn("min-w-0 break-words", l.failed && "text-negative")}>{l.text}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

/** Um aviso de ensaio por cada caminho, antes de se ligar o vigia. */
function WatchTest({ off }: { off: boolean }) {
  const [result, setResult] = useState<AutomationResult>({});
  const [pending, start] = useTransition();
  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface p-3">
      <p>
        {off && "Ainda não está ligado. "}O ensaio manda uma mensagem ao grupo da equipa e um email para si, a dizer que é um ensaio.
      </p>
      <button
        type="button"
        disabled={pending}
        onClick={() => start(async () => setResult(await testWatchAction().catch(() => ({ error: "Sem ligação: não ficou confirmado. Veja o grupo e o email antes de repetir." }))))}
        className={cn(btn, "border border-border hover:bg-muted")}
      >
        {pending ? "A enviar…" : "Experimentar os avisos"}
      </button>
      <div aria-live="polite">
        {result.error && <p className="text-negative">{result.error}</p>}
        {result.message && <p className="text-muted-foreground">{result.message}</p>}
      </div>
    </div>
  );
}

function NoRecord() {
  return (
    <span className="text-muted-foreground">
      <span aria-hidden>–</span>
      <span className="sr-only">Ainda sem resultados</span>
    </span>
  );
}

function StopFacts({ stop }: { stop: NonNullable<RoutineView["stop"]> }) {
  return (
    <div className="space-y-1">
      <p>
        <span className="font-medium">Ao parar, para:</span> {stop.stops}
      </p>
      <p>
        <span className="font-medium">Continua:</span> {stop.keeps}
      </p>
    </div>
  );
}
