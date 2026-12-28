"use client";

import { useEffect, useId, useRef, useState, useTransition, type ReactNode } from "react";
import Link from "next/link";
import { usePathname, useSearchParams } from "next/navigation";
import { ArrowDown, ArrowUp, X } from "lucide-react";
import { Sensitive } from "@/components/privacy-mode";
import type { ActionResult } from "@/app/(app)/agencia/actions";
import { cn, formatCurrency } from "@/lib/utils";

/** Peças comuns da Agência: cartões grandes, botões em cápsula e as mesmas posições do painel que a equipa já usa. */
export const card = "rounded-2xl border border-border bg-surface p-4 sm:p-6";
export const pill = "inline-flex min-h-10 items-center justify-center gap-2 rounded-full px-4 text-sm font-medium transition-colors disabled:pointer-events-none disabled:opacity-50";
export const primary = cn(pill, "bg-accent text-accent-foreground hover:opacity-90");
export const secondary = cn(pill, "border border-border hover:bg-muted");
export const field = "min-h-11 w-full rounded-xl border border-border bg-background px-3 text-base outline-none focus-visible:border-accent focus-visible:ring-2 focus-visible:ring-accent/30 disabled:opacity-60 sm:text-sm";

export const roasText = (n: number | null) => (n === null ? "—" : `${n.toFixed(2).replace(".", ",")}x`);
export const pctText = (n: number | null, digits = 1) => (n === null ? "—" : `${n.toFixed(digits).replace(".", ",")}%`);
export const intText = (n: number) => new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 1 }).format(n);
export const moneyText = (n: number | null, currency: string) => (n === null ? "—" : formatCurrency(n, currency));
export const dayText = (k: string) => k.split("-").reverse().join("/");
export const whenText = (iso: string) => new Intl.DateTimeFormat("pt-PT", { dateStyle: "short", timeStyle: "short", timeZone: "Europe/Lisbon" }).format(new Date(iso));

export function PageTitle({ title, sub, side, badge }: { title: string; sub?: ReactNode; side?: ReactNode; badge?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <div className="flex flex-wrap items-center gap-3">
          <h1 className="text-2xl font-semibold tracking-tight sm:text-3xl">{title}</h1>
          {badge}
        </div>
        {sub && <p className="text-sm text-muted-foreground">{sub}</p>}
      </div>
      {side}
    </div>
  );
}

/** Variação face ao período anterior. `good` diz se subir é bom, mau ou indiferente. */
export function Delta({ value, good = "up", className }: { value: number | null; good?: "up" | "down" | "none"; className?: string }) {
  if (value === null || Math.abs(value) < 0.05) return null;
  const up = value > 0;
  const Icon = up ? ArrowUp : ArrowDown;
  const tone = good === "none" ? "text-muted-foreground" : up === (good === "up") ? "text-positive" : "text-negative";
  return (
    <span className={cn("inline-flex items-center gap-0.5 text-xs font-semibold tabular-nums", tone, className)}>
      <Icon className="h-3 w-3" aria-hidden />
      <span className="sr-only">{up ? "Subiu" : "Desceu"}</span>
      {pctText(Math.abs(value))}
    </span>
  );
}

export function Badge({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "bad" | "warn" | "accent" }) {
  const tones = {
    neutral: "bg-muted text-muted-foreground",
    good: "bg-positive/15 text-positive",
    bad: "bg-negative/15 text-negative",
    warn: "bg-warning/15 text-warning",
    accent: "bg-accent/15 text-accent",
  };
  return <span className={cn("inline-flex shrink-0 items-center rounded-full px-2 py-0.5 text-xs font-medium", tones[tone])}>{children}</span>;
}

export function ShareBar({ value }: { value: number }) {
  return (
    <span className="flex items-center gap-2">
      <span className="h-1.5 w-20 overflow-hidden rounded-full bg-muted" aria-hidden>
        <span className="block h-full rounded-full bg-accent" style={{ width: `${Math.min(100, value)}%` }} />
      </span>
      <span className="w-9 text-right tabular-nums text-muted-foreground">{Math.round(value)}%</span>
    </span>
  );
}

/** Corre uma ação do servidor e guarda a resposta para mostrar ao lado do botão. */
export function useAction() {
  const [pending, start] = useTransition();
  const [result, setResult] = useState<ActionResult | null>(null);
  const run = (fn: () => Promise<ActionResult>, onOk?: () => void) => {
    setResult(null);
    start(async () => {
      let r: ActionResult;
      try {
        r = await fn();
      } catch {
        r = { ok: false, error: "Sem resposta da app. Verifique a ligação e atualize a página." };
      }
      setResult(r);
      if (r.ok) onOk?.();
    });
  };
  return { pending, result, run, clear: () => setResult(null) };
}

export function Result({ result }: { result: ActionResult | null }) {
  return (
    <p role="status" className={cn("text-sm empty:hidden", result?.ok === false ? "text-negative" : result?.warn ? "text-warning" : "text-positive")}>
      {result ? (result.ok ? result.message : result.error) : null}
    </p>
  );
}

export function Field({ label, hint, children }: { label: string; hint?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {children(id)}
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

/** Painel lateral, como o «New delivery» do painel anterior. No telemóvel ocupa o ecrã todo. */
export function SidePanel({ title, sub, onClose, onClosed, footer, children }: { title: string; sub?: string; /** Pedido para fechar: pode ser recusado. */ onClose: () => void; /** O navegador já fechou. */ onClosed: () => void; footer: ReactNode; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  useEffect(() => {
    const d = ref.current;
    if (d && !d.open) d.showModal();
  }, []);
  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      onCancel={(e) => {
        e.preventDefault();
        onClose();
      }}
      onClose={onClosed}
      className="fixed inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-full max-w-none border-l border-border bg-surface p-0 text-foreground backdrop:bg-black/50 sm:w-[28rem]"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-start justify-between gap-3 p-5">
          <div>
            <h2 id={titleId} className="text-xl font-semibold">
              {title}
            </h2>
            {sub && <p className="mt-1 text-sm text-muted-foreground">{sub}</p>}
          </div>
          <button type="button" onClick={onClose} aria-label="Fechar" className="grid h-10 w-10 shrink-0 place-items-center rounded-full border border-border hover:bg-muted">
            <X className="h-4 w-4" aria-hidden />
          </button>
        </div>
        <div className="flex-1 space-y-5 overflow-y-auto overscroll-contain px-5 pb-5">{children}</div>
        <div className="border-t border-border p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">{footer}</div>
      </div>
    </dialog>
  );
}

/** Páginas que só fazem sentido com uma loja escolhida. */
export function PickStore({ stores, text }: { stores: { id: string; name: string; domain: string; suspended: boolean }[]; text: string }) {
  const pathname = usePathname();
  const params = useSearchParams();
  const href = (id: string) => {
    const q = new URLSearchParams(params);
    q.set("store", id);
    return `${pathname}?${q}`;
  };
  return (
    <section className={card}>
      <h2 className="font-medium">{text}</h2>
      {stores.length === 0 && <p className="mt-2 text-sm text-muted-foreground">Ainda não há lojas. Adicione uma em Lojas, no modo Financeiro.</p>}
      <ul className="mt-4 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
        {stores.map((s) => (
          <li key={s.id}>
            <Link href={href(s.id)} className="flex min-h-14 items-center justify-between gap-2 rounded-xl border border-border px-4 py-2 hover:bg-muted">
              <span className="min-w-0">
                <Sensitive className="block truncate font-medium">{s.name}</Sensitive>
                <Sensitive className="block truncate text-xs text-muted-foreground">{s.domain}</Sensitive>
              </span>
              {s.suspended && <Badge tone="bad">Suspensa</Badge>}
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
