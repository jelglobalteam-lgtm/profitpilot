"use client";

import type React from "react";
import { HelpTip } from "@/components/help-tip";
import type { MiaBalanceEstimate } from "@/lib/cs-invoices";
import type { MiaWeek } from "@/lib/cs-mia-weekly";

const eur = (n: number) => new Intl.NumberFormat("pt-PT", { style: "currency", currency: "EUR" }).format(n);
const usd = (n: number) => `${new Intl.NumberFormat("pt-PT", { maximumFractionDigits: 2 }).format(n)} USD`;
const dm = (day: string) => `${day.slice(8, 10)}/${day.slice(5, 7)}`;
const when = (iso: string) =>
  new Date(iso).toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });

/** Passo de uma recarga: feito (verde) ou à espera (âmbar). */
function Step({ done, label, sub }: { done: boolean; label: string; sub?: string }) {
  return (
    <div className="flex min-w-0 flex-1 flex-col items-center text-center">
      <span
        className={`flex h-6 w-6 items-center justify-center rounded-full text-xs font-bold ${done ? "bg-positive/20 text-positive" : "bg-warning/20 text-warning"}`}
        aria-hidden
      >
        {done ? "✓" : "…"}
      </span>
      <span className="mt-1 text-xs font-medium">{label}</span>
      {sub && <span className="text-[11px] text-muted-foreground">{sub}</span>}
    </div>
  );
}

function WeekCard({ w, current }: { w: MiaWeek; current: boolean }) {
  const maxTax = Math.max(1, ...w.stores.map((s) => s.tax));
  return (
    <section className={`rounded-2xl border p-4 ${current ? "border-accent/40 bg-surface shadow-sm" : "border-border bg-surface"}`}>
      <header className="flex items-baseline justify-between gap-2">
        <h3 className="text-sm font-semibold">
          {current ? "Esta semana" : `Semana de ${dm(w.start)} a ${dm(w.end)}`}
          {current && <span className="ml-2 text-xs font-normal text-muted-foreground">{dm(w.start)} a {dm(w.end)}</span>}
        </h3>
        {w.balance && (
          <span className={`shrink-0 text-sm font-semibold tabular-nums ${w.balance.stated < 0 ? "text-negative" : "text-positive"}`}>
            {eur(w.balance.stated)}
            <HelpTip>
              {w.balance.estimated
                ? "Última conta que a Mia escreveu no grupo («All left»), mais as recargas e menos as faturas que entraram depois. É um saldo só para todas as lojas."
                : "Saldo pré-pago no fim da semana, segundo a última conta que a Mia escreveu no grupo («All left»). É um saldo só para todas as lojas."}
            </HelpTip>
            {w.balance.estimated && <span className="block text-right text-xs font-normal text-muted-foreground">estimativa</span>}
          </span>
        )}
      </header>

      <div className="mt-3 grid grid-cols-2 gap-2">
        <div className="rounded-xl bg-muted/40 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Encomendas</p>
          <p className="text-xl font-semibold tabular-nums">{w.orders}</p>
        </div>
        <div className="rounded-xl bg-muted/40 p-3">
          <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
            Imposto pago<HelpTip>{"Imposto aduaneiro da UE que a Mia paga por cada encomenda enviada para a UE, descontado do saldo pré-pago. Lojas fora da UE pagam 0 €."}</HelpTip>
          </p>
          <p className="text-xl font-semibold tabular-nums">{eur(w.tax)}</p>
        </div>
      </div>

      {w.stores.length > 0 && (
        <ul className="mt-3 space-y-1.5">
          {w.stores.map((s) => (
            <li key={s.store} className="text-sm">
              <div className="flex items-baseline justify-between gap-2">
                <span className="truncate">{s.store}</span>
                <span className="shrink-0 tabular-nums text-muted-foreground">
                  {s.orders} enc. · <span className="text-foreground">{eur(s.tax)}</span>
                </span>
              </div>
              <div className="mt-0.5 h-1.5 rounded-full bg-muted/50">
                <div className="h-1.5 rounded-full bg-accent/70" style={{ width: `${Math.round((s.tax / maxTax) * 100)}%` }} />
              </div>
            </li>
          ))}
        </ul>
      )}

      <p className="mt-3 text-sm">
        {w.announced === 0 ? (
          <span className="text-muted-foreground">Sem faturas anunciadas.</span>
        ) : (
          <>
            <span className={w.received === w.announced ? "text-positive" : "text-warning"}>
              {w.received === w.announced ? "✓" : "…"}
            </span>{" "}
            Faturas recebidas: {w.received} de {w.announced}
          </>
        )}
        <HelpTip>{"Faturas que a Mia anunciou no grupo e quantas já chegaram em PDF. Chegam sozinhas pela ponte do WhatsApp."}</HelpTip>
      </p>

      {w.payments.length > 0 && (
        <div className="mt-3 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Recargas enviadas<HelpTip>{"Transferências do banco para o saldo da Mia. «Creditada» quando a Mia a escreve no saldo, com o valor em euros que deu. Se ficar por creditar, a app prepara sozinha o pedido à Mia em «Mensagens por aprovar» da página WhatsApp."}</HelpTip>
          </p>
          {w.payments.map((p, n) => (
            <div key={n} className="flex items-center gap-1 rounded-xl border border-border px-2 py-2">
              <Step done label="Enviada" sub={`${usd(p.usd)} · ${dm(p.date)}`} />
              <span className={`h-px flex-1 ${p.status === "creditada" ? "bg-positive/60" : "bg-border"}`} />
              <Step
                done={p.status === "creditada"}
                label={p.status === "creditada" ? "Creditada" : "Por creditar"}
                sub={p.status === "creditada" && p.eur != null ? `${eur(p.eur)}${p.creditedAt ? ` · ${when(p.creditedAt).slice(0, 5)}` : ""}` : "a Mia ainda não a registou"}
              />
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

export type MiaStatus = { state: string; text: string; reply?: string };

/** Frase curta com o estado da conversa com a Mia sobre uma diferença, e a resposta dela quando houver. */
export function MiaStatusLine({ m }: { m: MiaStatus | null | undefined }) {
  if (!m) return null;
  const tone =
    m.state === "respondido" ? "text-positive" : m.state === "nao_se_reclama" ? "text-muted-foreground" : m.state === "por_reportar" || m.state === "por_aprovar" ? "text-warning" : "text-accent";
  return (
    <span className="mt-0.5 block text-xs">
      <span className={tone}>● {m.text}</span>
      {m.reply && <span className="mt-0.5 block border-l-2 border-border pl-2 italic text-muted-foreground">«{m.reply}»</span>}
    </span>
  );
}

export type MiaSummaryData = {
  /** `estimate`: o que entrou depois da última conta da Mia; null quando a conta dela é a mais recente. */
  balance: { at: string; stated: number; estimate: MiaBalanceEstimate | null } | null;
  pendingCredit: { date: string; usd: number }[];
  pendingCreditMia: MiaStatus | null;
  from: string | null;
  taxes: number;
  taxEur: number;
  parcels: {
    at: string;
    from: string;
    complete: boolean;
    orders: number;
    packages: number;
    split: { order: string; store: string; packages: number; avoidable: boolean; paidDays: string[]; extra: number; mia: MiaStatus }[];
    extra: number;
    avoidableExtra: number;
  } | null;
};

function Tile({ label, value, sub, tone, tip, children }: { label: string; value: string; sub?: string; tone?: "neg" | "pos" | "warn"; tip: string; children?: React.ReactNode }) {
  const color = tone === "neg" ? "text-negative" : tone === "pos" ? "text-positive" : tone === "warn" ? "text-warning" : "";
  return (
    <div className="rounded-xl bg-muted/40 p-3">
      <p className="text-[11px] uppercase tracking-wide text-muted-foreground">
        {label}
        <HelpTip>{tip}</HelpTip>
      </p>
      <p className={`text-xl font-semibold tabular-nums ${color}`}>{value}</p>
      {sub && <p className="text-[11px] text-muted-foreground">{sub}</p>}
      {children}
    </div>
  );
}

/** Uma linha da conta do saldo estimado. */
function MoveRow({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <dt className={`min-w-0 break-words ${strong ? "" : "text-muted-foreground"}`}>{label}</dt>
      <dd className="shrink-0 tabular-nums">{value}</dd>
    </div>
  );
}

/** Resumo do topo: saldo atual, encomendas enviadas, taxas pagas e taxas a dobrar. */
export function MiaSummary({ s }: { s: MiaSummaryData }) {
  const p = s.parcels;
  const doubles = p ? p.split.length : null;
  const pending = s.pendingCredit.reduce((t, x) => t + x.usd, 0);
  const estimate = s.balance?.estimate ?? null;
  const current = estimate ? estimate.value : (s.balance?.stated ?? 0);
  return (
    <section className="rounded-2xl border border-border bg-surface p-4">
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
        <Tile
          label={estimate ? "Saldo estimado" : "Saldo atual"}
          value={s.balance ? eur(current) : "sem conta"}
          sub={s.balance ? `${estimate ? "a Mia ainda não enviou a conta" : `conta da Mia de ${when(s.balance.at)}`}${pending ? ` · ${usd(pending)} por creditar` : ""}` : undefined}
          tone={s.balance ? (current < 0 ? "neg" : "pos") : undefined}
          tip="Saldo pré-pago de onde a Mia paga o imposto aduaneiro da UE. Um saldo só para todas as lojas. Vem da última conta dela no grupo; se entrou uma recarga ou uma fatura depois, a app soma-as e mostra uma estimativa até ela enviar conta nova. «Por creditar»: recarga que saiu do banco e que ela ainda não somou."
        >
          {pending > 0 && <MiaStatusLine m={s.pendingCreditMia} />}
        </Tile>
        <Tile
          label="Encomendas enviadas"
          value={p ? String(p.orders) : "…"}
          sub={p ? `${p.packages} pacotes · desde ${dm(p.from)}` : "a ler da PrimeFlow"}
          tip="Encomendas das lojas acompanhadas com rastreio na PrimeFlow, pela data da encomenda, nas últimas 6 semanas. Cada pacote (número de rastreio) paga uma taxa."
        />
        <Tile
          label="Taxas pagas"
          value={String(s.taxes)}
          sub={`${eur(s.taxEur)}${s.from ? ` · desde ${dm(s.from)}` : ""}`}
          tip="Taxas cobradas nas faturas da Mia das lojas acompanhadas, pela data da fatura, nas últimas 6 semanas. As faturas chegam uns dias depois do envio, por isso os números não coincidem semana a semana."
        />
        <Tile
          label="Taxas a dobrar"
          value={doubles == null ? "…" : String(doubles)}
          sub={doubles == null ? "a ler da PrimeFlow" : doubles === 0 ? "0 encomendas com taxa a dobrar" : `${eur(p!.extra)} a mais`}
          tone={doubles ? "warn" : doubles === 0 ? "pos" : undefined}
          tip="Encomendas que saíram em mais de um pacote e pagaram uma taxa por pacote. Evitáveis quando os pacotes vêm do mesmo fornecedor e transportadora (quase sempre por pagar as partes em dias diferentes; regra: pagar todas as partes no mesmo dia). A lista está em «Ver detalhe»."
        />
      </div>
      {s.balance && estimate && (
        <details className="mt-3 rounded-xl bg-muted/40 p-3 text-sm">
          <summary className="cursor-pointer text-xs font-medium">Como se chega ao saldo estimado</summary>
          <dl className="mt-2 space-y-1">
            <MoveRow label={`Última conta da Mia, ${when(s.balance.at)}`} value={eur(s.balance.stated)} />
            {estimate.moves.map((m, n) => (
              <MoveRow key={n} label={`${m.label} de ${m.date}`} value={`${m.amount > 0 ? "+" : ""}${eur(m.amount)}`} />
            ))}
            <div className="border-t border-border pt-1 font-semibold">
              <MoveRow label="Saldo estimado" value={eur(estimate.value)} strong />
            </div>
          </dl>
        </details>
      )}
      {p && p.split.length > 0 && (
        <p className="mt-2 text-xs text-muted-foreground">
          {p.split.filter((x) => x.avoidable).length} evitáveis ({eur(p.avoidableExtra)}), as outras saíram de armazéns ou transportadoras diferentes.
        </p>
      )}
    </section>
  );
}

/** Lista das encomendas com taxa a dobrar, para o «Ver detalhe». */
export function DoubleTaxList({ s, storeNames }: { s: MiaSummaryData; storeNames: Record<string, string> }) {
  const p = s.parcels;
  if (!p) return null;
  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface p-3 text-sm">
      <p className="font-medium">
        Taxas a dobrar desde {dm(p.from)}: {p.split.length === 0 ? "0 encomendas com taxa a dobrar" : `${p.split.length} encomendas, ${eur(p.extra)} a mais`}
        <HelpTip>{"Lido da PrimeFlow de 6 em 6 horas. Pacotes = números de rastreio diferentes na mesma encomenda."}</HelpTip>
      </p>
      {!p.complete && <p className="text-xs text-warning">Lista incompleta: a PrimeFlow devolveu mais encomendas do que a app lê de uma vez.</p>}
      {p.split.length > 0 && (
        <ul className="divide-y divide-border">
          {p.split.map((x) => (
            <li key={`${x.store}-${x.order}`} className="flex items-baseline justify-between gap-2 py-1.5">
              <span className="min-w-0">
                <span className="font-medium">#{x.order}</span> <span className="text-muted-foreground">{storeNames[x.store] ?? x.store}</span>
                <span className="block text-xs text-muted-foreground">
                  {x.packages} pacotes · {x.avoidable ? "mesmo fornecedor e transportadora" : "armazéns ou transportadoras diferentes"}
                  {x.paidDays.length > 1 ? ` · partes pagas a ${x.paidDays.map(dm).join(", ").replace(/, ([^,]*)$/, " e $1")}` : x.paidDays.length === 1 ? ` · pagas a ${dm(x.paidDays[0])}` : ""}
                </span>
                <MiaStatusLine m={x.mia} />
              </span>
              <span className={`shrink-0 tabular-nums ${x.avoidable ? "text-warning" : "text-muted-foreground"}`}>{x.extra > 0 ? `+${eur(x.extra)}` : "sem imposto"}</span>
            </li>
          ))}
        </ul>
      )}
      <p className="text-xs text-muted-foreground">Lido a {when(p.at)}.</p>
    </div>
  );
}

/** Acompanhamento da Mia, semana a semana. Só leitura. */
export function MiaWeekly({ weeks, syncedAt, summary }: { weeks: MiaWeek[]; syncedAt: string | null; summary?: MiaSummaryData }) {
  if (!weeks.length && !summary) return null;
  const [current, ...past] = weeks;
  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">
          Mia, semana a semana
          <HelpTip>{"Acompanhamento do imposto aduaneiro da UE pago pela Mia: encomendas e imposto por loja, faturas recebidas, recargas enviadas e se ela as creditou, e o saldo no fim de cada semana. Tudo lido sozinho do WhatsApp e do extrato. Não há nada a fazer aqui."}</HelpTip>
        </h2>
        {syncedAt && <span className="text-xs text-muted-foreground">atualizado {when(syncedAt)}</span>}
      </div>
      {summary && <MiaSummary s={summary} />}
      {current && <WeekCard w={current} current />}
      {past.length > 0 && (
        <details className="group">
          <summary className="cursor-pointer text-sm font-medium text-muted-foreground">Semanas anteriores ({past.length})</summary>
          <div className="mt-3 space-y-3">
            {past.map((w) => <WeekCard key={w.start} w={w} current={false} />)}
          </div>
        </details>
      )}
    </div>
  );
}
