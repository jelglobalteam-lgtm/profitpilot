"use client";

import { useState } from "react";
import { HelpTip } from "@/components/help-tip";
import type { PrimeflowPanelData } from "@/lib/primeflow-panel-data";
import { Done, MiaOutboxCard, SECONDARY, useDecision } from "../atendimento/mia-whatsapp-send";
import { setPrimeflowContactAction } from "./actions";
import { Closed } from "./mia-panel";

/**
 * Pedidos de ajuda no grupo da PrimeFlow, quando a Mia não resolve (Emanuel, 23/12/2026). À parte das mensagens à Mia:
 * nunca se juntam a elas, vão em português e nenhuma sai sem aprovação.
 */
export function PrimeflowPanel({ open, closed, people, contact, canApprove }: PrimeflowPanelData & { canApprove: boolean }) {
  const pending = open.filter((o) => ["por_aprovar", "falhou", "por_confirmar"].includes(o.status));
  const onTheWay = open.filter((o) => o.status === "aprovada" || o.status === "a_enviar");
  const send = { canApprove };
  return (
    <section id="primeflow" className="min-w-0 scroll-mt-20 space-y-3 pt-2 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-1.5">
        <h2 className="text-lg font-semibold">Mensagens para a PrimeFlow</h2>
        <HelpTip label="Mensagens para a PrimeFlow">
          Pedidos de ajuda no grupo da PrimeFlow, que é diferente do grupo da Mia. Nenhuma sai sem o seu sim. O texto que lê é
          o que segue, e a pessoa identificada com @ recebe a notificação. Depois do sim, sai na leitura seguinte (até 15 minutos).
        </HelpTip>
      </div>
      {pending.length === 0 ? (
        <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">Nada por aprovar.</p>
      ) : (
        <ul className="space-y-3">
          {pending.map((o) => (
            <MiaOutboxCard key={o.id} send={send} message={o} />
          ))}
        </ul>
      )}
      {onTheWay.length > 0 && (
        <Closed title="Aprovadas, a caminho da PrimeFlow" count={onTheWay.length}>
          <ul className="space-y-3">
            {onTheWay.map((o) => (
              <MiaOutboxCard key={o.id} send={send} message={o} />
            ))}
          </ul>
        </Closed>
      )}
      {closed.length > 0 && (
        <Closed title="Últimas enviadas e canceladas" count={closed.length}>
          <ul className="space-y-3">
            {closed.map((o) => (
              <MiaOutboxCard key={o.id} send={send} message={o} />
            ))}
          </ul>
        </Closed>
      )}
      {canApprove && <ContactPicker key={contact?.jid ?? ""} people={people} contact={contact} />}
    </section>
  );
}

/** Quem se identifica com @. O WhatsApp só diz o nome de quem já escreveu; dos outros mostra-se o número. */
function ContactPicker({ people, contact }: Pick<PrimeflowPanelData, "people" | "contact">) {
  const [jid, setJid] = useState(contact?.jid ?? "");
  const [name, setName] = useState(contact?.name ?? "");
  const { busy, run, error, done } = useDecision(`${contact?.jid}|${contact?.name}`);
  return (
    <details className="rounded-lg border border-border bg-surface p-3 text-sm" open={!contact}>
      <summary className="cursor-pointer font-medium">Quem se identifica: {contact ? contact.name : "por escolher"}</summary>
      {people.length === 0 ? (
        <p className="mt-2 text-muted-foreground">A lista de pessoas do grupo aparece depois da próxima leitura (até 15 minutos).</p>
      ) : (
        <div className="mt-2 space-y-3">
          <p className="text-muted-foreground">Escolha a pessoa a quem se pede ajuda. Quem ainda não escreveu no grupo aparece só com o número.</p>
          <label className="block space-y-1">
            <span className="font-medium">Pessoa</span>
            <select
              value={jid}
              disabled={busy}
              onChange={(e) => {
                setJid(e.target.value);
                setName(people.find((p) => p.jid === e.target.value)?.name ?? "");
              }}
              className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm"
            >
              <option value="">Escolher</option>
              {people.map((p) => (
                <option key={p.jid} value={p.jid}>
                  {[p.name, p.phone ? `+${p.phone}` : ""].filter(Boolean).join(" · ") || "Número escondido"}
                </option>
              ))}
            </select>
          </label>
          <label className="block space-y-1">
            <span className="font-medium">Nome</span>
            <input
              value={name}
              disabled={busy}
              maxLength={60}
              onChange={(e) => setName(e.target.value)}
              className="min-h-11 w-full rounded-lg border border-border bg-background px-3 text-base sm:text-sm"
            />
          </label>
          <button type="button" disabled={busy || !jid || !name.trim()} onClick={() => run(() => setPrimeflowContactAction({ jid, name }), "Guardado.")} className={SECONDARY}>
            Guardar
          </button>
          {done && <Done text={done} />}
        </div>
      )}
      {error && <p role="alert" className="mt-2 text-negative">{error}</p>}
    </details>
  );
}
