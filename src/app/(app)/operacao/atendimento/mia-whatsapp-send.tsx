"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { OutboxView } from "@/lib/whatsapp-outbox";
import { approveMiaBatchWhatsAppAction, decideOutboxAction } from "./whatsapp-send-actions";

export type MiaWhatsAppSend = {
  /** Grupo da Mia escolhido em Operação > WhatsApp e ponte ligada. */
  available: boolean;
  /** Só o proprietário aprova. */
  canApprove: boolean;
  policy: string;
  outbox: OutboxView[];
};

const STATUS: Record<string, { label: string; tone: string }> = {
  por_aprovar: { label: "À espera do seu sim", tone: "text-warning" },
  aprovada: { label: "Aprovada, sai na próxima leitura (até 15 min)", tone: "text-accent" },
  a_enviar: { label: "A enviar", tone: "text-accent" },
  enviada: { label: "Enviada", tone: "text-muted-foreground" },
  por_confirmar: { label: "Por confirmar: veja no grupo se saiu antes de reenviar", tone: "text-negative" },
  falhou: { label: "Falhou", tone: "text-negative" },
  cancelada: { label: "Cancelada", tone: "text-muted-foreground" },
};
const CATEGORY: Record<string, string> = { dinheiro: "Dinheiro", reembolso: "Reembolso", reclamacao: "Reclamação", operacional: "Operacional" };
const when = (iso: string) => new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", dateStyle: "short", timeStyle: "short" });

/** Botão "Aprovar e enviar pelo WhatsApp" da mensagem junta. */
export function MiaWhatsAppApprove({ send, ids, text }: { send: MiaWhatsAppSend; ids: string[]; text: string }) {
  const [pending, start] = useTransition();
  const [msg, setMsg] = useState<string | null>(null);
  const router = useRouter();
  if (!send.available || !send.canApprove || !text) return null;
  const queued = send.outbox.some((o) => o.text === text.trim() && ["aprovada", "a_enviar", "por_aprovar"].includes(o.status));
  return (
    <div className="space-y-1">
      <button
        type="button"
        disabled={pending || queued}
        onClick={() =>
          start(async () => {
            const r = await approveMiaBatchWhatsAppAction({ ids, text });
            setMsg(r.error ?? "Aprovada. Sai pelo WhatsApp na próxima leitura (até 15 min).");
            router.refresh();
          })
        }
        className="rounded-lg bg-accent px-3 py-1.5 text-sm font-medium text-accent-foreground disabled:opacity-50"
      >
        {queued ? "Já está na fila do WhatsApp" : "Aprovar e enviar pelo WhatsApp"}
      </button>
      {msg && <p className="text-xs text-muted-foreground">{msg}</p>}
    </div>
  );
}

/** Fila de mensagens do WhatsApp para o grupo da Mia: o que espera o sim, o que saiu e o que falhou. */
export function MiaWhatsAppQueue({ send }: { send: MiaWhatsAppSend }) {
  const [pending, start] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const router = useRouter();
  if (!send.available) {
    return (
      <p className="rounded-lg border border-border bg-surface p-3 text-sm text-muted-foreground">
        Envio pelo WhatsApp desligado: escolha o grupo da Mia em Operação, WhatsApp.
      </p>
    );
  }
  const decide = (id: string, approve: boolean) =>
    start(async () => {
      const r = await decideOutboxAction({ id, approve });
      setError(r.error ?? null);
      router.refresh();
    });
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">Mensagens pelo WhatsApp</p>
      <p className="text-xs text-muted-foreground">
        {send.policy === "sensiveis_com_sim"
          ? "Regra atual: só dinheiro, reembolsos, reclamações e a 1.ª mensagem precisam do seu sim (máx. 3 operacionais por dia sem sim)."
          : "Regra atual: cada mensagem precisa do seu sim."}
      </p>
      {send.outbox.length === 0 && <p className="text-muted-foreground">Ainda nada pedido.</p>}
      {send.outbox.map((o) => {
        const st = STATUS[o.status] ?? { label: o.status, tone: "" };
        return (
          <div key={o.id} className="space-y-1 border-t border-border pt-2 first:border-t-0 first:pt-0">
            <p className="text-xs">
              <span className={`font-medium ${st.tone}`}>{st.label}</span>
              <span className="text-muted-foreground">
                {" "}· {o.destino === "equipa" ? "Grupo Chefe JEL" : "Grupo da Mia"} · {CATEGORY[o.category] ?? o.category} · pedida por {o.requestedBy || "?"} a {when(o.createdAt)}
                {o.approvedHow === "politica" ? " · seguiu sem sim (regra)" : ""}
                {o.sentAt ? ` · enviada a ${when(o.sentAt)}` : ""}
              </span>
            </p>
            {o.reason && <p className="text-xs text-muted-foreground">Porquê: {o.reason}</p>}
            <p className="whitespace-pre-wrap">{o.text}</p>
            {o.error && <p className="text-xs text-negative">{o.error}</p>}
            {send.canApprove && ["por_aprovar", "falhou", "por_confirmar", "aprovada"].includes(o.status) && (
              <div className="flex gap-2">
                {(o.status === "por_aprovar" || o.status === "falhou") && (
                  <button type="button" disabled={pending} onClick={() => decide(o.id, true)} className="rounded-lg bg-accent px-3 py-1 text-xs font-medium text-accent-foreground disabled:opacity-50">
                    {o.status === "falhou" ? "Tentar outra vez" : "Aprovar e enviar"}
                  </button>
                )}
                <button type="button" disabled={pending} onClick={() => decide(o.id, false)} className="rounded-lg border border-border px-3 py-1 text-xs font-medium disabled:opacity-50">
                  Cancelar
                </button>
              </div>
            )}
          </div>
        );
      })}
      {error && <p className="text-xs text-negative">{error}</p>}
    </div>
  );
}
