import { businessResult } from "@/lib/pnl-core";
import { formatCurrency, formatPercent } from "@/lib/utils";
import type { buildWorkspacePnl } from "@/lib/metrics";

type PnlTotals = Awaited<ReturnType<typeof buildWorkspacePnl>>["totals"];

export function BusinessPnlPanel({
  totals,
  currency,
  fixedMonthly,
  storeCount,
}: {
  totals: PnlTotals;
  currency: string;
  fixedMonthly: number;
  storeCount: number;
}) {
  const money = (v: number) => formatCurrency(v, currency);
  const sharePerStore = storeCount > 0 ? fixedMonthly / storeCount : 0;
  const { beforeExpenses, expenses, result, marginPct } = businessResult(totals);

  return (
    <div className="space-y-4 rounded-lg border border-border bg-surface p-5">
      <div>
        <h2 className="text-lg font-semibold">Modo empresarial</h2>
        <p className="mt-0.5 text-sm text-muted-foreground">
          Lucro do período antes e depois das despesas registadas.
        </p>
      </div>

      <dl className="grid gap-3 sm:grid-cols-2">
        <div className="rounded-lg border border-border p-4">
          <dt className="text-xs font-medium text-muted-foreground">
            Lucro antes de despesas
          </dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums" data-sensitive>
            {money(beforeExpenses)}
          </dd>
        </div>
        <div className="rounded-lg border border-border p-4">
          <dt className="text-xs font-medium text-muted-foreground">
            Despesas do período
          </dt>
          <dd className={`mt-1 text-xl font-semibold tabular-nums ${expenses > 0 ? "text-negative" : ""}`} data-sensitive>
            {expenses > 0 ? "−" : ""}
            {money(expenses)}
          </dd>
        </div>
        <div className="rounded-lg border border-border p-4">
          <dt className="text-xs font-medium text-muted-foreground">
            Resultado
          </dt>
          <dd
            className={`mt-1 text-xl font-semibold tabular-nums ${result >= 0 ? "text-positive" : "text-negative"}`}
            data-sensitive
          >
            {money(result)}
          </dd>
          <p className="mt-1 text-xs text-muted-foreground">
            Margem {formatPercent(marginPct)}
          </p>
        </div>
        <div className="rounded-lg border border-border p-4">
          <dt className="text-xs font-medium text-muted-foreground">
            Fixos mensais em vigor
          </dt>
          <dd className="mt-1 text-xl font-semibold tabular-nums" data-sensitive>
            {money(fixedMonthly)}
          </dd>
          <p className="mt-1 text-xs text-muted-foreground">
            {fixedMonthly > 0
              ? `${money(sharePerStore)} por loja (${storeCount}). Já contam nas despesas do período.`
              : "Nenhum custo mensal registado: o resultado pode estar alto demais."}
          </p>
        </div>
      </dl>
    </div>
  );
}
