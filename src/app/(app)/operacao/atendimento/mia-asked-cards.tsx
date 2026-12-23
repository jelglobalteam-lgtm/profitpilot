"use client";

import { HelpTip } from "@/components/help-tip";
import type { RemovedAsk } from "@/lib/mia-asked";
import type { AskedPanel } from "@/lib/mia-panel-data";
import { Done, SECONDARY, useDecision, WaText, when } from "./mia-whatsapp-send";
import { restoreAskedAction } from "./whatsapp-send-actions";

/** Pedidos a ser comparados com o que já se escreveu no grupo. Só informação: o Emanuel não tem nada a decidir aqui. */
export function MiaAskedHeld({ asked }: { asked: AskedPanel }) {
  if (asked.held.length === 0) return null;
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">A conferir se já foi perguntado ({asked.held.length})</summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted-foreground">
          Já se escreveu no grupo sobre estas encomendas. O Claude está a comparar, e não precisa de fazer nada.
          {asked.readAt ? ` Grupo lido até ${when(asked.readAt)}.` : ""}
          <HelpTip label="A conferir se já foi perguntado">
            Se a pergunta já estiver no grupo, sai daqui sozinha e fica à espera da resposta da Mia. Se não estiver, volta à lista para aprovar; as que já
            tinham o seu sim seguem sem o pedir outra vez.
          </HelpTip>
        </p>
        <ul className="space-y-2">
          {asked.held.map((h) => (
            <li key={h.key} className="border-t border-border pt-2">
              {h.approved && <p className="text-xs text-muted-foreground">Já aprovada</p>}
              <p className="line-clamp-3 whitespace-pre-line">{h.text}</p>
            </li>
          ))}
        </ul>
      </div>
    </details>
  );
}

/** Um pedido retirado por já ter sido perguntado no grupo, com a mensagem que o perguntou. */
export function MiaRemovedCard({ ask, canRestore }: { ask: RemovedAsk; canRestore: boolean }) {
  const { busy, run, error, done } = useDecision(ask.key);
  return (
    <li className="space-y-2 rounded-lg border border-border bg-surface p-3">
      <p className="text-xs text-muted-foreground">
        {ask.part ? "Retirada em parte" : "Retirada"}
        {ask.at ? ` a ${when(ask.at)}` : ""}
      </p>
      <p>{ask.reason}</p>
      <details className="rounded-md border border-border p-2 text-xs" open>
        <summary className="cursor-pointer font-medium text-muted-foreground">
          No grupo: {ask.group.from}
          {ask.group.at ? `, ${when(ask.group.at)}` : ""}
        </summary>
        <WaText text={ask.group.text} className="mt-1" />
      </details>
      <details className="rounded-md border border-border p-2 text-xs">
        <summary className="cursor-pointer font-medium text-muted-foreground">{ask.part ? "O pedido como estava" : "O pedido que estava na app"}</summary>
        <WaText text={ask.textPt} className="mt-1" />
      </details>
      {done ? (
        <Done text={done} />
      ) : (
        canRestore &&
        ask.canRestore && (
          <button type="button" disabled={busy} onClick={() => run(() => restoreAskedAction(ask.key), "Reposta. Voltou à lista por aprovar.")} className={SECONDARY}>
            Repor na lista
          </button>
        )
      )}
      {error && <p role="alert" className="text-negative">{error}</p>}
    </li>
  );
}
