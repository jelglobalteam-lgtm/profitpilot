"use client";

import { useState } from "react";
import { approveEmailAction, closeEmailAction, prepareEmailAction } from "@/app/(app)/emails/actions";
import { Badge, Field, Result, card, field, intText, primary, secondary, useAction, whenText } from "@/app/(app)/agencia/ui";
import { APPROVED_TAG, AUDIENCE_DAYS, LIMITS, SHOPIFY_SEGMENT } from "@/lib/email/approval-core";
import type { ApprovalView, StoreApproval } from "@/lib/email/approvals";
import { cn } from "@/lib/utils";

const people = (n: number) => (n === 1 ? "1 pessoa" : `${intText(n)} pessoas`);
const STATUS: Record<ApprovalView["status"], { label: string; tone: "neutral" | "good" | "bad" | "warn" | "accent" }> = {
  proposed: { label: "À espera do sim", tone: "accent" },
  sending: { label: "A passar à Shopify", tone: "accent" },
  incomplete: { label: "Ficou a meio", tone: "warn" },
  done: { label: "Passado à Shopify", tone: "good" },
  rejected: { label: "Recusado", tone: "neutral" },
  stopped: { label: "Parado", tone: "neutral" },
};

function Letter({ e }: { e: ApprovalView }) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <div className="min-w-0 rounded-xl border border-border bg-background p-4" lang="it">
        <p className="break-words font-medium">{e.subject}</p>
        <p className="mt-2 whitespace-pre-line break-words text-sm">{e.text}</p>
      </div>
      <div className="min-w-0 rounded-xl border border-dashed border-border p-4">
        <p className="text-sm font-medium text-muted-foreground">Em português, só para si</p>
        <p className="mt-2 whitespace-pre-line break-words text-sm text-muted-foreground">{e.textPt}</p>
      </div>
    </div>
  );
}

function Setup() {
  return (
    <details className="text-sm">
      <summary className="cursor-pointer py-2 font-medium">O que tem de estar feito na Shopify</summary>
      <ol className="mt-1 list-decimal space-y-2 pl-5 text-muted-foreground">
        <li>Em Clientes, um segmento com este filtro: <code className="break-words rounded bg-muted px-1 py-0.5 text-xs [overflow-wrap:anywhere]">{SHOPIFY_SEGMENT}</code></li>
        <li>No Flow, um fluxo «Cliente entrou no segmento» seguido de «Send marketing email», com esse segmento e com o texto daqui.</li>
        <li>Um teste: pôr a etiqueta <code className="rounded bg-muted px-1 py-0.5 text-xs">{APPROVED_TAG}</code> num cliente nosso e ver o email chegar.</li>
      </ol>
      <p className="mt-2 text-muted-foreground">Se o fluxo estiver parado quando aprovar, o email não sai, e ativá-lo depois não o envia a quem já tem a etiqueta.</p>
    </details>
  );
}

function OpenEmail({ e, isOwner, sendsOn }: { e: ApprovalView; isOwner: boolean; sendsOn: boolean }) {
  const { pending, result, run } = useAction();
  const [ready, setReady] = useState(false);
  const proposed = e.status === "proposed";
  const left = e.people - e.sent - e.dropped;
  return (
    <div className={cn(card, "space-y-4")}>
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-pretty font-semibold">{proposed ? <>Enviar este email a <span data-sensitive>{people(e.people)}</span>?</> : "Email aos checkouts antigos"}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            Abandonaram o checkout nos últimos {AUDIENCE_DAYS} dias, aceitaram emails no pop-up e nunca compraram.
            {e.withCase > 0 && ` Ficam de fora ${people(e.withCase)} com um caso aberto no atendimento.`}
          </p>
        </div>
        <Badge tone={STATUS[e.status].tone}>{STATUS[e.status].label}</Badge>
      </div>
      <Letter e={e} />
      {!proposed && <p className="text-sm">Já passaram {people(e.sent)}{left > 0 ? ` e faltam ${people(left)}` : ""}.</p>}
      {e.error && <p className="text-sm text-negative">{e.error}</p>}
      <Setup />
      {!sendsOn && <p className="text-sm text-warning">O envio ainda está desligado na app. Pode ver, mudar e recusar, mas não enviar.</p>}
      {isOwner ? (
        <>
          {sendsOn && (proposed || e.canContinue) && (
            <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm">
              <input type="checkbox" checked={ready} onChange={(ev) => setReady(ev.target.checked)} className="h-5 w-5 shrink-0 accent-accent" />
              O fluxo da Shopify está ativo e tem este texto.
            </label>
          )}
          <div className="flex flex-wrap gap-2">
            {(proposed || e.canContinue) && (
              <button type="button" disabled={pending || !sendsOn || !ready} onClick={() => run(() => approveEmailAction(e.id, e.preparedAt, ready))} className={primary}>
                {pending ? "A tratar…" : proposed ? `Aprovar e enviar a ${people(e.people)}` : "Continuar"}
              </button>
            )}
            <button type="button" disabled={pending} onClick={() => run(() => closeEmailAction(e.id))} className={secondary}>
              {proposed ? "Não enviar" : "Parar aqui"}
            </button>
          </div>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Só o proprietário pode aprovar.</p>
      )}
      <Result result={result} />
      <p className="text-xs text-muted-foreground">Preparado por {e.preparedBy} a {whenText(e.preparedAt)}.</p>
    </div>
  );
}

function Prepare({ storeId, a }: { storeId: string; a: StoreApproval }) {
  const { pending, result, run } = useAction();
  const [t, setT] = useState(a.start);
  const [open, setOpen] = useState(false);
  const set = (k: keyof typeof t) => (ev: { target: { value: string } }) => setT({ ...t, [k]: ev.target.value });
  return (
    <details open={open} onToggle={(ev) => setOpen(ev.currentTarget.open)} className="rounded-2xl border border-border bg-surface px-4 py-2 sm:px-6">
      <summary className="cursor-pointer py-2 text-sm font-medium">{a.open ? "Mudar o texto ou refazer a lista" : "Preparar um email aos checkouts antigos"}</summary>
      <form
        className="space-y-4 pb-4 pt-2"
        onSubmit={(ev) => {
          ev.preventDefault();
          run(() => prepareEmailAction(storeId, t), () => setOpen(false));
        }}
      >
        <Field label="Assunto">{(id) => <input id={id} name="subject" autoComplete="off" lang="it" required maxLength={LIMITS.subject} value={t.subject} onChange={set("subject")} className={field} />}</Field>
        <Field label="Texto do email" hint="Tem de ser igual ao que está na Shopify: a app não o consegue pôr lá nem confirmar.">
          {(id) => <textarea id={id} name="text" autoComplete="off" lang="it" required maxLength={LIMITS.text} rows={10} value={t.text} onChange={set("text")} className={cn(field, "py-3")} />}
        </Field>
        <Field label="Tradução para português" hint="Só para quem aprova. Não é enviada.">
          {(id) => <textarea id={id} name="textPt" autoComplete="off" required maxLength={LIMITS.text} rows={10} value={t.textPt} onChange={set("textPt")} className={cn(field, "py-3")} />}
        </Field>
        <button type="submit" disabled={pending} className={secondary}>{pending ? "A ler a lista…" : "Fazer a lista e pedir o sim"}</button>
      </form>
      <Result result={result} />
    </details>
  );
}

export function EmailApprovalPanel({ storeId, a, isOwner, canPrepare, sendsOn }: { storeId: string; a: StoreApproval; isOwner: boolean; canPrepare: boolean; sendsOn: boolean }) {
  return (
    <div className="space-y-3">
      {a.open && <OpenEmail key={`${a.open.id}-${a.open.preparedAt}-${a.open.status}`} e={a.open} isOwner={isOwner} sendsOn={sendsOn} />}
      {canPrepare && (!a.open || a.open.status === "proposed") && <Prepare storeId={storeId} a={a} />}
      {!a.open && a.last && (
        <p className="text-sm text-muted-foreground">
          Último: «{a.last.subject}». {STATUS[a.last.status].label}
          {a.last.sent > 0 && `, ${people(a.last.sent)}`}
          {a.last.decidedAt && `, decidido por ${a.last.decidedBy} a ${whenText(a.last.decidedAt)}`}.
        </p>
      )}
    </div>
  );
}
