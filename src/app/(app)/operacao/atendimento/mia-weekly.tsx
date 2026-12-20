"use client";

import { InfoTip } from "@/components/info-tip";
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
          <span className={`text-sm font-semibold tabular-nums ${w.balance.stated < 0 ? "text-negative" : "text-positive"}`}>
            {eur(w.balance.stated)}
            <InfoTip text="Saldo pré-pago no fim da semana, segundo a última conta que a Mia escreveu no grupo («All left»). É um saldo só para todas as lojas." />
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
            Imposto pago<InfoTip text="Imposto aduaneiro da UE que a Mia paga por cada encomenda enviada para a UE, descontado do saldo pré-pago. Lojas fora da UE pagam 0 €." />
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
        <InfoTip text="Faturas que a Mia anunciou no grupo e quantas já chegaram em PDF. Chegam sozinhas pela ponte do WhatsApp." />
      </p>

      {w.payments.length > 0 && (
        <div className="mt-3 space-y-2">
          <p className="text-xs font-medium text-muted-foreground">
            Recargas enviadas<InfoTip text="Transferências do banco para o saldo da Mia. «Creditada» quando a Mia a escreve no saldo, com o valor em euros que deu. Se ficar por creditar, a app prepara sozinha o pedido à Mia na fila do separador Mia." />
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

/** Acompanhamento da Mia, semana a semana. Só leitura. */
export function MiaWeekly({ weeks, syncedAt }: { weeks: MiaWeek[]; syncedAt: string | null }) {
  if (!weeks.length) return null;
  const [current, ...past] = weeks;
  return (
    <div className="space-y-3">
      <div className="flex items-baseline justify-between">
        <h2 className="text-base font-semibold">
          Mia, semana a semana
          <InfoTip text="Acompanhamento do imposto aduaneiro da UE pago pela Mia: encomendas e imposto por loja, faturas recebidas, recargas enviadas e se ela as creditou, e o saldo no fim de cada semana. Tudo lido sozinho do WhatsApp e do extrato. Não há nada a fazer aqui." />
        </h2>
        {syncedAt && <span className="text-xs text-muted-foreground">atualizado {when(syncedAt)}</span>}
      </div>
      <WeekCard w={current} current />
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
