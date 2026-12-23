"use client";

import { useId, type ReactNode } from "react";
import { eur } from "@/lib/cost-guard-core";

/**
 * O dinheiro antes do texto (Emanuel, 23/12/2026: «às vezes aprovo as coisas sem ler»). Nas mensagens à Mia, um
 * custo confirma-se a escrever o valor; nos reembolsos a clientes basta um toque (19:42 do mesmo dia). O servidor volta a conferir.
 */
export function CostBox({ amount, title, children }: { amount: number; title: string; children?: ReactNode }) {
  return (
    <div className="space-y-1 rounded-lg border-2 border-negative bg-negative/10 p-3">
      <p className="text-sm font-semibold text-negative">{title}</p>
      <p className="text-3xl font-bold tabular-nums">{eur(amount)}</p>
      {children}
    </div>
  );
}

export function TypedAmount({ label, value, onChange, disabled }: { label: string; value: string; onChange: (v: string) => void; disabled?: boolean }) {
  const id = useId();
  return (
    <div className="space-y-1">
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      <input
        id={id}
        type="text"
        inputMode="decimal"
        autoComplete="off"
        value={value}
        disabled={disabled}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-11 w-full max-w-48 rounded-lg border border-border bg-background px-3 text-base tabular-nums"
      />
    </div>
  );
}

/** O que o email promete ao cliente e nos pode custar dinheiro. */
export function PromiseBox({ sentences, children }: { sentences: string[]; children?: ReactNode }) {
  return (
    <div className="space-y-2 rounded-lg border-2 border-negative bg-negative/10 p-3">
      <p className="text-sm font-semibold text-negative">Promete ao cliente:</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {sentences.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      {children}
    </div>
  );
}

/** Frases que podem ter um custo, com a confirmação à parte. */
export function MaybeCost({ sentences, checked, onChange, disabled }: { sentences: string[]; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="space-y-2 rounded-lg border-2 border-warning bg-warning/10 p-3">
      <p className="text-sm font-semibold">Pode ter um custo. Ninguém autorizou nenhum valor.</p>
      <ul className="list-disc space-y-1 pl-5 text-sm">
        {sentences.map((s) => (
          <li key={s}>{s}</li>
        ))}
      </ul>
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
        <input type="checkbox" className="h-5 w-5 shrink-0" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
        Vi, e não autorizo nenhum custo com esta mensagem.
      </label>
    </div>
  );
}
