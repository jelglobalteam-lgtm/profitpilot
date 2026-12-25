"use client";

import { useState } from "react";
import { HelpTip } from "@/components/help-tip";
import type { RemovedAsk } from "@/lib/mia-asked";
import type { AskedPanel } from "@/lib/mia-panel-data";
import { Done, SECONDARY, useDecision, WaText, when } from "./mia-whatsapp-send";
import { releaseProofAction, restoreAskedAction } from "./whatsapp-send-actions";

/** Deixar passar um falso alarme do travão. Pouco à vista: o normal é o Claude tratar disto. */
function ReleaseForm({ id }: { id: string }) {
  const [reason, setReason] = useState("");
  const { busy, run, error, done } = useDecision(id);
  if (done) return <Done text={done} />;
  return (
    <details className="text-xs">
      <summary className="cursor-pointer py-2 font-medium text-muted-foreground">É um falso alarme? Deixar passar</summary>
      <form
        className="space-y-2"
        onSubmit={(e) => {
          e.preventDefault();
          void run(() => releaseProofAction(id, reason), "Libertado. Se nada mais o segurar, volta à lista para aprovar.");
        }}
      >
        <label className="block">
          Porque pode seguir
          <input name="motivo" autoComplete="off" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={300} className="mt-1 min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base" />
        </label>
        <button type="submit" disabled={busy || !reason.trim()} className={SECONDARY}>{busy ? "A libertar…" : "Deixar passar"}</button>
        {error && <p role="alert" className="text-negative">{error}</p>}
      </form>
    </details>
  );
}

/** Pedidos a ser revistos antes de se poderem aprovar, com o que mudou ou o que lhes falta provar. */
export function MiaAskedHeld({ asked, canRelease }: { asked: AskedPanel; canRelease: boolean }) {
  if (asked.held.length === 0) return null;
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">A rever antes de aprovar ({asked.held.length})</summary>
      <div className="mt-2 space-y-2">
        <p className="text-muted-foreground">
          Mudou alguma coisa depois de estes pedidos serem escritos, ou falta-lhes uma prova. O Claude revê-os de hora a hora. Só um que ele não consiga provar, por exemplo porque uma imagem da cotação não abre, fica à espera de si.
          <HelpTip label="A rever antes de aprovar">
            Um pedido vem para aqui quando alguém escreve no grupo sobre a mesma encomenda, quando muda o rastreio ou quando muda o caso do cliente.
            Vem também quando pede uma tabela de medidas sem se terem aberto as imagens da cotação aceite, quando pergunta stock ou preço numa troca, ou quando diz à Mia que temos o contacto do transportador.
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
              {h.brake && canRelease && <ReleaseForm id={h.key} />}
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
