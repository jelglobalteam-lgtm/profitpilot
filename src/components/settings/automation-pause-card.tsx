"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import { CirclePause, CirclePlay } from "lucide-react";
import { HelpTip } from "@/components/help-tip";
import { setAutomationsPausedAction, type AutomationResult } from "@/app/(app)/definicoes/automation-actions";

const btn = "rounded-lg px-4 py-2.5 text-sm font-medium disabled:opacity-60";

/** Botão «Parar tudo», com confirmação no próprio cartão. */
export function AutomationPauseCard({ paused, since, byName, showLink = true }: { paused: boolean; since: string; byName: string; showLink?: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [result, setResult] = useState<AutomationResult>({});
  const [pending, start] = useTransition();

  const run = () =>
    start(async () => {
      let r: AutomationResult;
      try {
        r = await setAutomationsPausedAction(!paused);
      } catch {
        r = { error: "Sem ligação: não ficou confirmado. Atualize a página para ver o estado." };
      }
      setResult(r);
      if (!r.error) setConfirming(false);
    });

  const Icon = paused ? CirclePlay : CirclePause;
  return (
    <section id="parar-tudo" className="rounded-lg border border-border bg-surface p-4">
      <h2 className="flex items-center text-sm font-semibold">
        Envios e tarefas automáticas
        <HelpTip label="O que para">
          Param os emails aos clientes, as mensagens para a Mia e para o grupo da equipa, os lembretes, os reembolsos e
          créditos, os pedidos na PrimeFlow, as importações e as alterações nas lojas feitas pelas rotinas. A leitura de
          vendas, anúncios e mensagens continua, porque não envia nada. As tarefas do Claude que
          a app lança nem chegam a arrancar; as outras ainda acordam à hora marcada, leem o aviso e terminam.
        </HelpTip>
      </h2>
      <p className="mt-1 text-sm text-muted-foreground">
        {paused ? (
          <>
            <span className="font-medium text-negative">Tudo parado</span>
            {byName && <> por {byName}</>} a {since}. O que aprovar fica guardado e só sai depois de retomar.
          </>
        ) : (
          <>
            Pode parar tudo de uma vez.
          </>
        )}
        {showLink && (
          <>
            {" "}
            <Link href="/operacao/automacoes" className="font-medium text-accent hover:underline">
              Ver cada uma e parar só uma
            </Link>
          </>
        )}
      </p>

      {confirming ? (
        <div className="mt-3 rounded-lg border border-border bg-background p-3">
          <p className="text-sm">
            {paused
              ? "Retomar? Nada sai de rajada: as mensagens para a Mia que ficaram na fila voltam a pedir o seu sim e os emails aprovados são verificados outra vez antes de sair."
              : "Parar tudo agora? Nenhum email, mensagem ou reembolso sai até voltar a ligar."}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={run}
              disabled={pending}
              className={`${btn} ${paused ? "bg-accent text-accent-foreground" : "bg-negative text-white"} hover:opacity-90`}
            >
              {pending ? "Um momento…" : paused ? "Sim, retomar" : "Sim, parar tudo"}
            </button>
            <button
              type="button"
              onClick={() => setConfirming(false)}
              disabled={pending}
              className={`${btn} border border-border hover:bg-muted`}
            >
              Voltar
            </button>
          </div>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => {
            setResult({});
            setConfirming(true);
          }}
          className={`${btn} mt-3 inline-flex w-full items-center justify-center gap-2 border sm:w-auto ${
            paused ? "border-accent/40 text-accent" : "border-negative/40 text-negative"
          } hover:bg-muted`}
        >
          <Icon aria-hidden className="h-4 w-4" />
          {paused ? "Retomar tudo" : "Parar tudo"}
        </button>
      )}

      <div aria-live="polite">
        {result.error && (
          <p className="mt-3 rounded-lg border border-negative/30 bg-negative/10 px-3 py-2 text-sm text-negative">{result.error}</p>
        )}
        {result.message && !paused && <p className="mt-3 text-sm text-muted-foreground">{result.message}</p>}
      </div>
    </section>
  );
}
