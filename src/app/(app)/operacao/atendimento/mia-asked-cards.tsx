"use client";

import { HelpTip } from "@/components/help-tip";
import type { RemovedAsk } from "@/lib/mia-asked";
import type { AskedPanel } from "@/lib/mia-panel-data";
import { Done, SECONDARY, useDecision, WaText, when } from "./mia-whatsapp-send";
import { restoreAskedAction } from "./whatsapp-send-actions";

/** Pedidos a ser revistos antes de se poderem aprovar, com o que mudou. Só informação: não há nada a decidir aqui. */
export function MiaAskedHeld({ asked }: { asked: AskedPanel }) {
  if (asked.held.length === 0) return null;
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">A rever antes de aprovar ({asked.held.length})</summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted-foreground">
          Aconteceu alguma coisa depois de estes pedidos serem escritos. O Claude revê-os de hora a hora, e não precisa de fazer nada.
          <HelpTip label="A rever antes de aprovar">
            Um pedido vem para aqui quando alguém escreve no grupo sobre a mesma encomenda, quando muda o rastreio ou quando muda o caso do cliente.
            Depois de revisto, volta à lista para aprovar, corrigido se for preciso, ou sai com o motivo à vista. Os que já tinham o seu sim e continuam
            iguais seguem sem o pedir outra vez.
          </HelpTip>
        </p>
        <ul className="space-y-2">
          {asked.held.map((h) => (
            <li key={h.key} className="border-t border-border pt-2">
              <p className="font-medium">{h.why}</p>
              {h.approved && <p className="text-xs text-muted-foreground">Já aprovada</p>}
              <p className="line-clamp-3 whitespace-pre-line">{h.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

const TITLE: Record<RemovedAsk["result"], string> = {
  ja_perguntado: "Retirado: já se tinha perguntado no grupo",
  em_parte: "Corrigido: uma parte já se tinha perguntado no grupo",
  corrigido: "Corrigido",
  retirado: "Retirado",
  respondido: "Retirado: a Mia já escreveu sobre isto",
};

/** Um pedido corrigido ou retirado antes de seguir, com o motivo e o texto que tinha. */
export function MiaRemovedCard({ ask, canRestore }: { ask: RemovedAsk; canRestore: boolean }) {
  const { busy, run, error, done } = useDecision(ask.key);
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3">
      <p className="text-xs text-muted-foreground">
        {TITLE[ask.result]}
        {ask.at ? ` a ${when(ask.at)}` : ""}
      </p>
      <p>{ask.reason}</p>
      {ask.group && (
        <details className="rounded-md border border-border p-2 text-xs">
          <summary className="cursor-pointer font-medium text-muted-foreground">
            No grupo: {ask.group.from}
            {ask.group.at ? `, ${when(ask.group.at)}` : ""}
          </summary>
          <WaText text={ask.group.text} className="mt-1" />
        </details>
      )}
      <details className="rounded-md border border-border p-2 text-xs">
        <summary className="cursor-pointer font-medium text-muted-foreground">{ask.part ? "O pedido como estava" : "O pedido que estava na app"}</summary>
        <WaText text={ask.textPt} className="mt-1" />
      </details>
      {done ? (
        <Done text={done} />
      ) : (
        canRestore &&
        ask.canRestore && (
          <button type="button" disabled={busy} onClick={() => run(() => restoreAskedAction(ask.key), ask.part ? "Reposto. Voltou ao texto que tinha." : "Reposto. Voltou à lista por aprovar.")} className={SECONDARY}>
            {ask.part ? "Repor o texto anterior" : "Repor na lista"}
          </button>
        )
      )}
      {error && <p role="alert" className="text-negative">{error}</p>}
    </li>
  );
}
