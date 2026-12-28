"use client";

import { Check, ShieldAlert } from "lucide-react";
import { setSuspensionAction } from "@/app/(app)/agencia/actions";
import { Result, secondary, useAction } from "@/app/(app)/agencia/ui";
import type { AgencyStoreView } from "@/lib/agency/views";
import { cn } from "@/lib/utils";

const STEPS = [
  { title: "As nossas alterações", text: "Corrigir na loja o que o Google aponta." },
  { title: "A nossa revisão", text: "Rever tudo antes de enviar." },
  { title: "Recurso enviado", text: "Pedido feito ao Google. Não se mexe na conta." },
  { title: "Resposta do Google", text: "Esperar a decisão." },
];

/** Os quatro passos até a conta voltar. Enquanto durar, a Agência não decide nem altera nada. */
export function SuspendedBanner({ store, canEdit }: { store: AgencyStoreView; canEdit: boolean }) {
  const { pending, result, run } = useAction();
  return (
    <section className="rounded-2xl border border-negative/40 bg-negative/10 p-4 sm:p-6">
      <div className="flex gap-3">
        <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-negative" aria-hidden />
        <div>
          <h2 className="font-semibold">Conta suspensa pelo Google</h2>
          <p className="mt-1 text-sm text-muted-foreground">Não há decisões nem lançamentos até a conta voltar.</p>
        </div>
      </div>
      <ol className="mt-5 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        {STEPS.map((s, i) => {
          const done = i < store.suspendedStep;
          const now = i === store.suspendedStep;
          return (
            <li key={s.title} aria-current={now ? "step" : undefined} className={cn("rounded-xl border p-3", now ? "border-negative/50 bg-surface" : "border-border/60")}>
              <p className="flex items-center gap-2 text-sm font-medium">
                <span className={cn("grid h-6 w-6 shrink-0 place-items-center rounded-full text-xs", done ? "bg-positive/20 text-positive" : now ? "bg-negative text-white" : "bg-muted text-muted-foreground")}>
                  {done ? <Check className="h-3.5 w-3.5" aria-label="Feito" /> : i + 1}
                </span>
                {s.title}
              </p>
              <p className="mt-1.5 text-xs text-muted-foreground">{s.text}</p>
              {canEdit && !now && (
                <button type="button" disabled={pending} onClick={() => run(() => setSuspensionAction(store.id, true, i))} className="mt-2 min-h-8 text-xs font-medium text-accent underline-offset-2 hover:underline">
                  Estamos aqui
                </button>
              )}
            </li>
          );
        })}
      </ol>
      <div className="mt-4 flex flex-wrap items-center gap-3">
        <a href="https://support.google.com/adspolicy/answer/6008942" target="_blank" rel="noreferrer" className={secondary}>
          Regras do Google
        </a>
        <Result result={result} />
      </div>
    </section>
  );
}
