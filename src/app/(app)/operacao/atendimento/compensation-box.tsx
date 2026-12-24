"use client";

import { useState, useTransition } from "react";
import { CostBox } from "@/components/cost-confirm";
import { eur, moneyClaim } from "@/lib/cost-guard-core";
import { compensationKey, compensationLabel, confirmationText, needsNegotiation, outOfFunnel, payLabel } from "@/lib/cs-compensation";
import type { CsCaseView } from "@/lib/cs-types";
import { cn } from "@/lib/utils";
import { payCompensationAction } from "./actions";

const day = (iso: string) => new Date(iso).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", year: "numeric" });

/** O que está gravado agora, em palavras. */
function stateText(c: CsCaseView, reply: string): string {
  const comp = c.compensation!;
  const emailWaits = c.status === "para_aprovar" || c.status === "reembolso" || c.status === "escalar";
  if (comp.status === "executada") return `Feita${comp.executedAt ? ` a ${day(comp.executedAt)}` : ""}${comp.transactionId ? ` (${comp.transactionId})` : ""}.`;
  if (comp.hold) return comp.hold;
  if (comp.status === "em_execucao") return "Está a ser feita.";
  if (comp.status === "confirmada") return "Confirmada por si, ainda por fazer.";
  if (comp.status === "falhada") return `Não foi feita: ${comp.error || "ver a cronologia"}`;
  if (!emailWaits) return "Ainda não foi feita.";
  const claim = moneyClaim(reply);
  if (claim === "feito") return "Ainda não foi feita. Este email diz ao cliente que já foi, por isso só sai depois de carregar no botão.";
  if (claim === "duvida")
    return "Ainda não foi feita. Este email fala do dinheiro sem ficar claro que é só uma proposta, por isso só sai depois de carregar no botão. Se o cliente ainda não aceitou, não carregue: corrija o texto.";
  return "Ainda não foi feita. Este email só a propõe: aprová-lo não devolve nada.";
}

/**
 * Devolução, crédito ou cancelamento do caso, com o único botão que o faz. Aprovar o email nunca devolve dinheiro
 * (24/12/2026).
 */
export function CompensationBox({ c, reply, canEdit }: { c: CsCaseView; reply: string; canEdit: boolean }) {
  const comp = c.compensation!;
  const [asking, setAsking] = useState(false);
  const [negotiated, setNegotiated] = useState(false);
  const [pending, start] = useTransition();
  const [result, setResult] = useState<{ error?: string; message?: string } | null>(null);
  const mustNegotiate = needsNegotiation(comp);
  const settle = comp.status === "em_execucao";
  const canPay = canEdit && comp.status !== "executada" && (!settle || !!comp.hold);
  const onlyOffer = comp.status === "proposta" && moneyClaim(reply) !== "feito";

  // Depois de recarregar, o motivo já está escrito em cima: só se repete para quem ouve a página.
  const alreadySaid = Boolean(result?.error && comp.hold?.includes(result.error.replace(/^[^:]*: /, "")));

  const pay = () =>
    start(async () => {
      setResult(null);
      setAsking(false);
      setResult(
        // O valor e o tipo que estavam no ecrã: se mudaram entretanto, o servidor recusa.
        await payCompensationAction({ caseId: c.id, seenAmount: comp.amount.toFixed(2), seenKey: compensationKey(comp), negotiated }).catch(() => ({
          error: "Sem ligação: não se sabe se ficou feita. Atualize a página para ver o estado.",
        })),
      );
    });

  return (
    <section aria-label="Compensação" className={cn("space-y-2 rounded-lg border p-3 text-sm", comp.hold ? "border-warning/60 bg-warning/10" : "border-border")}>
      <p className="font-medium">
        {compensationLabel(comp)}: {comp.percent}%{comp.baseAmount ? ` de ${eur(comp.baseAmount)}${comp.baseNote ? ` (${comp.baseNote})` : ""}` : ""} ({eur(comp.amount)})
      </p>
      {comp.negotiatedAt ? (
        <p className="inline-block rounded-full border border-accent/60 bg-accent/10 px-2 py-0.5 text-xs font-medium">
          Negociada pelo Emanuel, fora do funil ({day(comp.negotiatedAt)})
        </p>
      ) : (
        mustNegotiate && (
          <p className="rounded-md bg-warning/10 px-2 py-1 text-xs font-medium text-warning">
            Fora do funil{comp.baseAmount ? " e só sobre parte dos artigos" : ""}: só se faz com a marca «Negociada por mim».
          </p>
        )
      )}
      <p className={comp.hold ? "font-medium" : "text-muted-foreground"}>{stateText(c, reply)}</p>
      <div aria-live="polite">
        {pending && <p>{settle ? "A ler o Shopify…" : "A fazer no Shopify…"}</p>}
        {!pending && result?.error && <p className={alreadySaid ? "sr-only" : "text-negative"}>{result.error}</p>}
        {!pending && result?.message && <p className="font-medium text-positive">{result.message}</p>}
      </div>
      {canPay && !asking && (
        <button
          type="button"
          disabled={pending}
          onClick={() => (settle ? pay() : setAsking(true))}
          className="min-h-11 rounded-lg border border-negative px-3 py-1.5 text-sm font-semibold text-negative hover:bg-negative/10 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
        >
          {settle ? "Ver se ficou feita" : payLabel(comp)}
        </button>
      )}
      {asking && (
        <div role="group" aria-label="Confirmar a devolução" className="space-y-3">
          <CostBox amount={comp.amount} title={comp.kind === "credito" ? "Crédito de loja para o cliente" : "Sai da sua conta"}>
            <p className="text-sm">{confirmationText(comp, c.orderNumber)}</p>
          </CostBox>
          {onlyOffer && (
            <p className="rounded-md bg-warning/10 px-2 py-1 text-sm font-medium text-warning">O email deste caso não diz que o cliente aceitou. Avance só se já aceitou.</p>
          )}
          {outOfFunnel(comp.kind, comp.percent) && (
            <p className="rounded-md bg-warning/10 px-2 py-1 text-xs font-medium text-warning">{outOfFunnel(comp.kind, comp.percent)}</p>
          )}
          {mustNegotiate && (
            <label className="flex items-start gap-2 rounded-md border border-border p-2 text-sm">
              <input type="checkbox" checked={negotiated} onChange={(e) => setNegotiated(e.target.checked)} className="mt-0.5" />
              <span>
                <span className="font-medium">Negociada por mim.</span> Sei que está fora do funil e autorizo este valor. Fica registado na cronologia.
              </span>
            </label>
          )}
          <p className="text-xs text-muted-foreground">Faz-se logo no Shopify, uma única vez, e o cliente recebe o aviso do Shopify. Não se pode desfazer.</p>
          <div className="flex flex-wrap justify-end gap-2">
            <button type="button" onClick={() => setAsking(false)} className="min-h-11 rounded-lg border border-border px-3 py-1.5 text-sm font-medium hover:bg-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent">
              Cancelar
            </button>
            <button
              type="button"
              disabled={pending || (mustNegotiate && !negotiated)}
              onClick={pay}
              className="min-h-11 rounded-lg bg-negative px-3 py-1.5 text-sm font-semibold text-white hover:opacity-90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
            >
              Sim, {payLabel(comp).replace(/^./, (x) => x.toLowerCase())}
            </button>
          </div>
        </div>
      )}
    </section>
  );
}
