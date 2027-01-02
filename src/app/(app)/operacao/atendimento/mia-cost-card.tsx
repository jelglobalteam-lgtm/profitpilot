"use client";

import { useEffect, useState } from "react";
import type { CostView } from "@/lib/mia-cost";
import { amountConfirmed, eur } from "@/lib/cost-guard-core";
import { CostBox, TypedAmount } from "@/components/cost-confirm";
import { Done, OriginalText, PRIMARY, SECONDARY, useDecision, WaText, when } from "./mia-whatsapp-send";
import { authorizeMiaCostAction, viewMiaCostAction } from "./whatsapp-send-actions";

/** Um pedido à Mia retido por aceitar um custo. Autoriza-se aqui só o que o cliente já pagou; o servidor volta a conferir. */
export function MiaCostCard({ id, text, textPt, available, held }: { id: string; text: string; textPt: string; available: boolean; held: boolean }) {
  const [view, setView] = useState<CostView | { error: string } | null>(null);
  const [tries, setTries] = useState(0);
  const [typed, setTyped] = useState("");
  const { busy, run, error, done } = useDecision(text);
  useEffect(() => {
    let live = true;
    viewMiaCostAction(id)
      .catch(() => ({ error: "Não foi possível ver o pagamento." }))
      .then((v) => live && setView(v));
    return () => {
      live = false;
    };
  }, [id, text, tries]);
  const cost = view && "orders" in view ? view : null;
  const max = cost?.maxEur ?? null;
  const ready = cost?.payment && max !== null && !cost.error && available && !held;
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      {!view && <p role="status" className="text-muted-foreground">A ver o valor e se o cliente já pagou…</p>}
      {cost && max !== null && (
        <CostBox amount={max} title={cost.payment ? "A Mia vai cobrar, no máximo" : "Custo por autorizar"}>
          <p className="text-sm">
            {cost.what || "Custo da Mia"} · {cost.orders.map((n) => `#${n}`).join(", ")}
            {cost.store ? ` (${cost.store})` : ""}
          </p>
          {cost.payment && (
            <p className="text-sm font-medium">
              O cliente já pagou {eur(cost.payment.amount)} na {cost.payment.name}, a {when(cost.payment.at)}.
            </p>
          )}
        </CostBox>
      )}
      <WaText text={textPt || text} />
      <OriginalText text={text} />
      {cost && !cost.payment && (
        <p className="rounded-md bg-warning/10 px-2 py-1">
          <span className="font-medium">Só o Emanuel pode autorizar</span>, por escrito, na conversa com o Chefe. {cost.why}
        </p>
      )}
      {cost?.payment && held && <p className="text-muted-foreground">A conferir se ainda faz sentido. Depois disso já se pode autorizar.</p>}
      {cost?.payment && !available && <p className="text-muted-foreground">O envio para a Mia está desligado.</p>}
      {done && <Done text={done} />}
      {ready && !done && (
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            void run(() => authorizeMiaCostAction({ id, text, textPt, amount: typed }), "Autorizado. A mensagem sai na próxima leitura (até 15 minutos), salvo se aparecer aqui que está à espera.");
          }}
        >
          <TypedAmount label={`Para autorizar, escreva o valor: ${eur(max)}`} value={typed} onChange={setTyped} disabled={busy} />
          <button type="submit" disabled={busy || !amountConfirmed(typed, max)} className={PRIMARY}>
            {busy ? "A autorizar…" : `Autorizar ${eur(max)} e enviar`}
          </button>
        </form>
      )}
      {(error || view?.error) && <p role="alert" className="text-negative">{error || view?.error}</p>}
      {view && !cost?.payment && !done && (
        <button type="button" onClick={() => { setView(null); setTries((n) => n + 1); }} className={SECONDARY}>
          Ver outra vez se o cliente pagou
        </button>
      )}
    </li>
  );
}
