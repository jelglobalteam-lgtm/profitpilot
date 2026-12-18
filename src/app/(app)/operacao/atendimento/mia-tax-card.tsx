"use client";

import { useState } from "react";
import type { InvoiceData } from "@/lib/cs-invoice-data";
import { cn } from "@/lib/utils";

const money = (n: number, c = "EUR") =>
  new Intl.NumberFormat("pt-PT", { style: "currency", currency: c }).format(n);
const day = (d: Date | string) =>
  new Date(d).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" });

function Stat({ label, value, hint, bad }: { label: string; value: string; hint: string; bad?: boolean }) {
  return (
    <div className="min-w-0 rounded-lg border border-border bg-background p-3">
      <p className="text-[13px] text-muted-foreground">{label}</p>
      <p className={cn("mt-1 text-xl font-semibold tabular-nums", bad && "text-negative")}>{value}</p>
      <p className="mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );
}

/** Imposto UE e comissão da agência: o que se deve e o que foi cobrado, sem importar PDFs. */
export function MiaTaxCard({ data }: { data: InvoiceData }) {
  const { miaTax: t, agency: a } = data;
  const [all, setAll] = useState(false);
  const [show, setShow] = useState(false);
  const rows = t.invoices.filter((i) => i.amount > 0 || i.orders.length > 0);
  const visible = all ? rows : rows.slice(0, 12);
  const loose = Math.max(0, t.unlisted.length - t.unlistedCapacity);

  return (
    <section className="space-y-4 rounded-lg border border-border bg-surface p-4">
      <div>
        <h2 className="text-base font-semibold">Conferência pela conversa da Mia</h2>
        <p className="mt-1 text-sm text-muted-foreground">
          Lida das mensagens dela: número, valor e lista de encomendas. A tarifa é por encomenda, não por artigo.
          {t.coveredUntil && ` Conversa lida até ${day(t.coveredUntil)}.`}
        </p>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <Stat
          label="Saldo de impostos"
          value={t.balance ? money(t.balance.value) : "—"}
          hint={t.balance ? `Indicado pela Mia em ${day(t.balance.at)}` : "Sem saldo na conversa"}
          bad={(t.balance?.value ?? 0) < 0}
        />
        <Stat
          label="Cobrado outra vez"
          value={money(t.extraTotal)}
          hint={`${t.repeatedOrders} encomendas que saíram em partes`}
          bad={t.extraTotal > 0}
        />
        <Stat
          label="Expedidas sem fatura"
          value={String(loose)}
          hint={
            t.unlistedCapacity > 0
              ? `Mais ${Math.min(t.unlisted.length, t.unlistedCapacity)} que cabem em ${t.withoutList.map((i) => i.number).join(", ")}, sem lista`
              : "Nenhuma fatura sem lista"
          }
        />
        <Stat
          label="Comissão da agência por faturar"
          value={a.from ? money(a.fee, a.currency) : "—"}
          hint={a.from ? `10% de ${money(a.spend, a.currency)}, de ${day(`${a.from}T12:00:00Z`)} a ${day(`${a.to}T12:00:00Z`)}` : "Sem gasto por faturar"}
        />
      </div>

      {a.stores.length > 1 && (
        <p className="text-xs text-muted-foreground">
          Comissão por loja: {a.stores.map((s) => `${s.name} ${money(s.fee, a.currency)}`).join(" · ")}. Última fatura
          registada: {a.lastInvoice ?? "nenhuma"}.
        </p>
      )}

      {rows.length > 0 && (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead className="text-[13px] text-muted-foreground">
              <tr>
                <th className="py-2 pr-3 font-medium">Fatura</th>
                <th className="py-2 pr-3 font-medium">Data</th>
                <th className="py-2 pr-3 font-medium">Loja</th>
                <th className="py-2 pr-3 text-right font-medium">Valor</th>
                <th className="py-2 pr-3 text-right font-medium">Encomendas</th>
                <th className="py-2 font-medium">Já cobradas antes</th>
              </tr>
            </thead>
            <tbody>
              {visible.map((i) => (
                <tr key={`${i.number}-${i.amount}`} className="border-t border-border align-top">
                  <td className="py-2 pr-3 font-medium">{i.number}</td>
                  <td className="py-2 pr-3">{day(i.at)}</td>
                  <td className="py-2 pr-3">{i.store ? (t.storeNames[i.store] ?? "—") : "—"}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{money(i.amount)}</td>
                  <td className="py-2 pr-3 text-right tabular-nums">{i.orders.length || "sem lista"}</td>
                  <td className="py-2 text-xs">
                    {i.repeated.length > 0 ? (
                      <span className={i.extra > 0 ? "text-negative" : "text-muted-foreground"}>
                        {i.repeated.map((n) => `#${n}`).join(", ")}
                        {i.extra > 0 ? ` (${money(i.extra)} a mais)` : " (já descontado)"}
                      </span>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        {rows.length > 12 && (
          <button type="button" className="rounded-md border border-border px-3 py-1 text-sm hover:bg-muted" onClick={() => setAll((v) => !v)}>
            {all ? "Ver só as últimas" : `Ver as ${rows.length} faturas`}
          </button>
        )}
        {t.unlisted.length > 0 && (
          <button type="button" className="rounded-md border border-border px-3 py-1 text-sm hover:bg-muted" onClick={() => setShow((v) => !v)}>
            {show ? "Esconder encomendas sem fatura" : "Ver encomendas sem fatura"}
          </button>
        )}
      </div>
      {show && (
        <p className="text-xs leading-relaxed text-muted-foreground">
          {t.unlisted.map((u) => `${t.storeNames[u.store] ?? ""} #${u.number}`).join(", ")}
        </p>
      )}
      {t.balanceErrors.length > 0 && (
        <p className="text-xs text-muted-foreground">
          Contas de saldo que não batem certo:{" "}
          {t.balanceErrors.map((b) => `${day(b.at)}, a Mia indica ${money(b.stated)} e a soma dela dá ${money(b.computed)}`).join("; ")}.
        </p>
      )}
    </section>
  );
}
