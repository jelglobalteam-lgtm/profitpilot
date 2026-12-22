import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { ShieldAlert } from "lucide-react";
import { ExportFormatLinks } from "@/components/export-format-links";
import { getCurrentUser } from "@/lib/auth";
import { canAccessStore } from "@/lib/store-access";
import { listStoreChargebacks } from "@/lib/chargebacks";
import { scopeQueryFromInput } from "@/lib/scope-query";
import { CollapsibleSection } from "@/components/collapsible-section";
import { HelpTip } from "@/components/help-tip";
import { outcomeSentence } from "@/lib/chargeback-outcome";
import { cn, formatCurrency } from "@/lib/utils";

export const metadata: Metadata = { title: "Chargebacks" };
export const dynamic = "force-dynamic";

export default async function ChargebacksPage({
  searchParams,
}: {
  searchParams: Promise<{
    store?: string;
    period?: string;
    from?: string;
    to?: string;
    dates?: string;
  }>;
}) {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  const { store: storeId, period, from, to, dates } = await searchParams;
  if (!storeId) redirect("/dashboard");
  if (!canAccessStore(user.storeAccess, storeId)) redirect("/dashboard");

  const { rows, stats, storeName, currency } = await listStoreChargebacks(
    user,
    storeId,
    { period, from, to, dates },
  );

  const o = stats.outcomes;
  const money = (v: number) => formatCurrency(v, currency);
  const kpis: { label: string; value: string; sub?: string; tone?: string; help: string }[] = [
    {
      label: "Dinheiro perdido",
      value: money(o.perdida.amount),
      sub: o.perdida.count ? `${o.perdida.count} perdida${o.perdida.count === 1 ? "" : "s"}` : "nenhuma perdida",
      tone: o.perdida.amount > 0 ? "text-negative" : undefined,
      help: "Disputas que o banco deu ao cliente (perdidas, aceites pela loja ou com a cobrança devolvida). É o único valor que saiu de facto.",
    },
    {
      label: "Em curso",
      value: String(o.em_curso.count),
      sub: o.em_curso.count ? `${money(o.em_curso.amount)} em jogo` : undefined,
      tone: o.em_curso.count ? "text-warning" : undefined,
      help: "Disputas ainda sem decisão do banco. O valor fica retido pela Shopify até haver resultado.",
    },
    {
      label: "Ganhas",
      value: String(o.ganha.count),
      sub: o.ganha.count ? `${money(o.ganha.amount)} recuperados` : undefined,
      tone: o.ganha.count ? "text-positive" : undefined,
      help: "Disputas decididas a favor da loja: o dinheiro ficou ou voltou para a loja.",
    },
    {
      label: "Taxa de disputas",
      value: stats.chargebackRateFmt,
      sub: `${stats.count} em ${stats.ordersInPeriod} encomendas`,
      help: "Disputas abertas no período a dividir pelas encomendas do mesmo período, contando também as ganhas. Os bancos e a Shopify começam a desconfiar a partir de cerca de 1%.",
    },
  ];


  const scopeQs = scopeQueryFromInput({
    period,
    from,
    to,
    dates,
    store: storeId,
  });
  const exportHref = scopeQs
    ? `/api/export/chargebacks?${scopeQs}`
    : `/api/export/chargebacks?store=${storeId}`;

  return (
    <div className="mx-auto max-w-5xl space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold tracking-tight">
          Chargebacks · <span data-sensitive>{storeName || "Loja"}</span>
        </h1>
        {rows.length > 0 && (
        <ExportFormatLinks href={exportHref} />
        )}
      </div>

      <p className="text-sm text-muted-foreground" data-sensitive>
        {outcomeSentence(o)}
        {o.perdida.count === 0 && stats.count > 0 ? " Nada perdido." : ""}
      </p>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        {kpis.map((k) => (
          <div
            key={k.label}
            className="rounded-lg border border-border bg-surface p-5"
          >
            <p className="flex items-center gap-1 text-[13px] font-medium text-muted-foreground">
              {k.label}
              <HelpTip label={k.label}>{k.help}</HelpTip>
            </p>
            <p className={cn("mt-1 text-2xl font-semibold tabular-nums", k.tone)} data-sensitive>
              {k.value}
            </p>
            {k.sub && (
              <p className="mt-0.5 text-xs text-muted-foreground" data-sensitive>
                {k.sub}
              </p>
            )}
          </div>
        ))}
      </div>

      {rows.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-lg border border-border bg-surface p-12 text-center">
          <ShieldAlert className="h-8 w-8 text-muted-foreground" />
          <p className="mt-3 text-sm font-medium">Sem chargebacks no período.</p>
          <p className="mt-1 text-sm text-muted-foreground">
            Sincroniza a loja para importar disputas do Shopify Payments.
          </p>
        </div>
      ) : (
        <CollapsibleSection
          title="Lista de disputas"
          badge={
            <span className="rounded-md border border-border px-2 py-0.5 text-xs font-medium text-muted-foreground">
              {rows.length}
            </span>
          }
          flush
        >
        <>
          <div className="hidden overflow-x-auto rounded-lg border border-border bg-surface lg:block">
            <table className="w-full min-w-[640px] text-sm">
              <thead>
                <tr className="text-left text-xs font-medium text-muted-foreground">
                  <th className="px-5 py-3">Pedido</th>
                  <th className="px-5 py-3">Data</th>
                  <th className="px-5 py-3">Estado</th>
                  <th className="px-5 py-3">Motivo</th>
                  <th className="px-5 py-3 text-right">Valor</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr
                    key={r.id}
                    className="border-t border-border hover:bg-muted"
                  >
                    <td className="px-5 py-3 font-medium" data-sensitive>
                      {r.orderName}
                    </td>
                    <td className="px-5 py-3 tabular-nums text-muted-foreground">
                      {r.initiatedAtLabel}
                    </td>
                    <td className="px-5 py-3"><OutcomeBadge outcome={r.outcome} label={r.statusLabel} /></td>
                    <td className="px-5 py-3 text-muted-foreground">
                      {r.reason}
                    </td>
                    <td className={cn("px-5 py-3 text-right tabular-nums", r.outcome === "perdida" ? "text-negative" : "text-muted-foreground")} data-sensitive>
                      {r.amountBaseFmt}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <div className="space-y-3 lg:hidden">
            {rows.map((r) => (
              <div
                key={r.id}
                className="rounded-lg border border-border bg-surface p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-medium" data-sensitive>
                      {r.orderName}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      {r.initiatedAtLabel}
                    </p>
                  </div>
                  <OutcomeBadge outcome={r.outcome} label={r.statusLabel} />
                </div>
                <p className="mt-2 text-xs text-muted-foreground">{r.reason}</p>
                <p className={cn("mt-2 text-sm tabular-nums", r.outcome === "perdida" ? "text-negative" : "text-muted-foreground")} data-sensitive>
                  {r.amountBaseFmt}
                </p>
              </div>
            ))}
          </div>
        </>
        </CollapsibleSection>
      )}
    </div>
  );
}

function OutcomeBadge({ outcome, label }: { outcome: "ganha" | "perdida" | "em_curso"; label: string }) {
  return (
    <span
      className={cn(
        "inline-flex rounded-full border px-2 py-0.5 text-xs font-medium",
        outcome === "ganha" && "border-positive/40 text-positive",
        outcome === "perdida" && "border-negative/40 text-negative",
        outcome === "em_curso" && "border-warning/40 text-warning",
      )}
    >
      {label}
    </span>
  );
}
