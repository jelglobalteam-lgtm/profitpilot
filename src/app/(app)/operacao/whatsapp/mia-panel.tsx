"use client";

import type { ReactNode } from "react";
import { HelpTip } from "@/components/help-tip";
import { buildMiaBatch, planMiaBatch, queuedMiaIds, sharedOrders } from "@/lib/cs-mia-batch";
import type { CsMiaMessageView } from "@/lib/cs-types";
import { miaUninterpreted } from "@/lib/mia-coverage";
import { MiaBatchCard, MiaOutboxCard, MiaPolicySelect, type MiaWhatsAppSend } from "../atendimento/mia-whatsapp-send";
import { MiaSendGuard, type MiaCoverageView } from "../atendimento/mia-send-guard";

/**
 * "Mensagens por aprovar": o único sítio da app onde se aprova o que segue para a Mia (Emanuel e Chefe, 21/12/2026).
 * Fora da app, só por palavras na conversa (whatsapp_mia_approve_spoken, 22/12/2026).
 * O separador Mia do Atendimento e a linha "mensagem à Mia" do Para decidir trazem para aqui (#mensagens).
 */
export function MiaPanel({ messages, whatsapp, coverage, now }: { messages: CsMiaMessageView[]; whatsapp: MiaWhatsAppSend; coverage: MiaCoverageView; now: string }) {
  return (
    <MiaSendGuard coverage={coverage}>
      <MiaPanelBody messages={messages} whatsapp={whatsapp} coverage={coverage} now={now} />
    </MiaSendGuard>
  );
}

/** Bloco fechado por baixo da lista: só informação, sem nada por aprovar. */
function Closed({ title, count, children }: { title: string; count?: number; children: ReactNode }) {
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm">
      <summary className="cursor-pointer font-medium">
        {title}
        {count != null ? ` (${count})` : ""}
      </summary>
      <div className="mt-2">{children}</div>
    </details>
  );
}

function MiaPanelBody({ messages, whatsapp, coverage, now }: { messages: CsMiaMessageView[]; whatsapp: MiaWhatsAppSend; coverage: MiaCoverageView; now: string }) {
  const { outbox } = whatsapp;
  const plan = planMiaBatch(messages, new Date(now).getTime(), queuedMiaIds(outbox));
  const batch = buildMiaBatch(plan);
  const forUser = plan.held.filter((h) => h.forUser);
  // Uma só lista com tudo o que pede uma ação sua, venha das rotinas ou da fila do WhatsApp.
  const toApprove = outbox.filter((o) => o.status === "por_aprovar");
  const problems = outbox.filter((o) => o.status === "falhou" || o.status === "por_confirmar");
  const onTheWay = outbox.filter((o) => o.status === "aprovada" || o.status === "a_enviar");
  const done = outbox.filter((o) => o.status === "enviada" || o.status === "cancelada");
  const unsent = [...toApprove, ...problems, ...onTheWay];
  const othersOf = (id: string) => [batch.text, ...unsent.filter((o) => o.id !== id).map((o) => o.text)];
  const empty = !batch.text && toApprove.length === 0 && problems.length === 0;

  return (
    <section id="mensagens" className="min-w-0 scroll-mt-20 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1.5">
        <h2 className="text-lg font-semibold">Mensagens por aprovar</h2>
        <HelpTip label="Mensagens por aprovar">
          Tudo o que espera o seu sim para seguir para o grupo da Mia está nesta lista. Lê em português; à Mia segue sempre o
          texto em inglês, que pode abrir em «Texto original». Aprova-se aqui ou por palavras, na conversa com o Chefe. Depois do
          sim, sai na leitura seguinte (até 15 minutos). As mensagens para o grupo da equipa não precisam de aprovação.
        </HelpTip>
      </div>
      {!whatsapp.available && (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">
          O envio para a Mia está desligado: falta ligar o WhatsApp ou escolher o grupo dela.
        </p>
      )}
      {batch.text && miaUninterpreted(coverage) && (
        <p className="rounded-lg border border-negative/40 bg-surface p-3 text-sm text-negative">
          A Mia escreveu no grupo e a rotina ainda não leu. Se aprovar já, pode repetir um pedido a que ela respondeu. A rotina
          corre de hora a hora, ao minuto 05.
        </p>
      )}
      {empty ? (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">Nada por aprovar.</p>
      ) : (
        <ul className="space-y-3">
          {batch.text && (
            <MiaBatchCard send={whatsapp} plan={plan} unsent={unsent.map((o) => o.text)} />
          )}
          {[...toApprove, ...problems].map((o) => (
            <MiaOutboxCard key={o.id} send={whatsapp} message={o} shared={sharedOrders(o.text, othersOf(o.id))} />
          ))}
        </ul>
      )}
      {/* Só os que precisam de uma decisão sua; os que a rotina tem de reescrever ficam com a rotina. */}
      {forUser.length > 0 && (
        <div className="space-y-1 rounded-lg border border-warning/40 bg-surface p-3 text-sm">
          <p className="font-medium">Lembretes à espera da sua decisão</p>
          {forUser.map(({ message: m, why }) => (
            <p key={m.id} className="break-words text-muted-foreground [overflow-wrap:anywhere]">
              {m.textPt} <span className="font-medium text-foreground">({why})</span>
            </p>
          ))}
        </div>
      )}
      {onTheWay.length > 0 && (
        <Closed title="Aprovadas, a caminho da Mia" count={onTheWay.length}>
          <ul className="space-y-3">
            {onTheWay.map((o) => (
              <MiaOutboxCard key={o.id} send={whatsapp} message={o} />
            ))}
          </ul>
        </Closed>
      )}
      {plan.waiting.length > 0 && (
        <Closed title="À espera da resposta da Mia" count={plan.waiting.length}>
          <div className="space-y-1">
            {plan.waiting.map((m) => (
              <p key={m.id} className="text-muted-foreground">{m.textPt}</p>
            ))}
          </div>
        </Closed>
      )}
      {done.length > 0 && (
        <Closed title="Últimas enviadas e canceladas" count={done.length}>
          <ul className="space-y-3">
            {done.map((o) => (
              <MiaOutboxCard key={o.id} send={whatsapp} message={o} />
            ))}
          </ul>
        </Closed>
      )}
      {whatsapp.available && (
        <Closed title="Regra de envio">
          <MiaPolicySelect send={whatsapp} />
        </Closed>
      )}
    </section>
  );
}
