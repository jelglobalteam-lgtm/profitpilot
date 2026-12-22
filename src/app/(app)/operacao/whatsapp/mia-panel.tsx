"use client";

import { HelpTip } from "@/components/help-tip";
import { miaBatchMessage, miaBatchMessagePt } from "@/lib/cs-quotes";
import { planMiaBatch, reminderText } from "@/lib/cs-mia-batch";
import type { CsMiaMessageView } from "@/lib/cs-types";
import { MiaWhatsAppApprove, MiaWhatsAppQueue, OriginalText, WaText, type MiaWhatsAppSend } from "../atendimento/mia-whatsapp-send";
import { MIA_ROUTINE_HINT, MiaSendGuard, miaUninterpreted, type MiaCoverageView } from "../atendimento/mia-send-guard";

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

function MiaPanelBody({ messages, whatsapp, coverage, now }: { messages: CsMiaMessageView[]; whatsapp: MiaWhatsAppSend; coverage: MiaCoverageView; now: string }) {
  const uninterpreted = miaUninterpreted(coverage);
  const { fresh, reminders, held, waiting } = planMiaBatch(messages, new Date(now).getTime());
  const toSend = [...fresh, ...reminders];
  // Depois de uma resposta intermédia da Mia, o lembrete usa o texto de seguimento escrito pela rotina, não a pergunta original.
  const text = miaBatchMessage(fresh.map((m) => m.textEn), reminders.map(reminderText));
  // Em português para o Emanuel ver o que aprova; à Mia segue sempre o texto em inglês.
  const textPt = miaBatchMessagePt(fresh.map((m) => m.textPt), reminders.map((m) => m.textPt));
  const forUser = held.filter((h) => h.forUser);

  return (
    <section id="mensagens" className="min-w-0 scroll-mt-20 space-y-3 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1.5">
        <h2 className="text-lg font-semibold">Mensagens por aprovar</h2>
        <HelpTip label="O que é isto?">
          O que as rotinas querem perguntar ou cobrar à Mia no grupo dela. Lê em português; à Mia segue sempre o texto em inglês, que pode abrir em «Texto original». Nada sai sem o seu sim. As mensagens para o grupo da equipa saem sozinhas e aparecem mais abaixo.
        </HelpTip>
      </div>
      {uninterpreted && (
        <p className="rounded-lg border border-negative/40 bg-surface p-3 text-sm font-medium text-negative">{MIA_ROUTINE_HINT}</p>
      )}
      {toSend.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">Nada por enviar à Mia.</p>
      ) : (
        <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
          {textPt ? (
            <>
              <WaText text={textPt} />
              <OriginalText text={text} />
            </>
          ) : (
            <WaText text={text} />
          )}
          <MiaWhatsAppApprove send={whatsapp} ids={toSend.map((m) => m.id)} text={text} textPt={textPt} />
        </div>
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
      <MiaWhatsAppQueue send={whatsapp} />
      {waiting.length > 0 && (
        <details className="rounded-lg border border-border bg-surface p-3 text-sm">
          <summary className="cursor-pointer font-medium">À espera da resposta da Mia ({waiting.length})</summary>
          <div className="mt-2 space-y-1">
            {waiting.map((m) => (
              <p key={m.id} className="text-muted-foreground">{m.textPt}</p>
            ))}
          </div>
        </details>
      )}
    </section>
  );
}
