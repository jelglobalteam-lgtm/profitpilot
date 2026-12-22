import { ArrowDownRight, ArrowUpRight } from "lucide-react";
import { cn } from "@/lib/utils";
import { Sensitive } from "@/components/privacy-mode";
import type { SummaryKpi } from "@/lib/metrics";
import { HelpTip } from "@/components/help-tip";
import { metricHelp, metricLabel } from "@/lib/metric-labels";

function formatDelta(delta: number, isPoints?: boolean) {
  const abs = Math.abs(delta).toFixed(1).replace(".", ",");
  return isPoints ? `${abs} pp` : `${abs}%`;
}

function periodFromDeltaLabel(label?: string): string | null {
  if (!label) return null;
  const cleaned = label
    .replace(/^var\.?\s*%?\s*vs\s+/i, "")
    .replace(/^vs\s+/i, "")
    .trim();
  return cleaned || null;
}

/** Card legado (lojas) — tipografia limpa, sem ícones decorativos. */
export function StoreKpiCard({
  label,
  value,
  title,
  delta,
  deltaLabel,
  deltaIsPoints,
}: SummaryKpi) {
  const positive = (delta ?? 0) >= 0;
  const significant = Math.abs(delta ?? 0) >= 10 || label === "Net Profit";
  const period = periodFromDeltaLabel(deltaLabel);

  return (
    <div className="min-w-0 rounded-lg border border-border bg-surface p-5">
      <p className="flex items-center gap-1 text-[13px] font-medium text-muted-foreground">
        {metricLabel(label)}
        {metricHelp(label) && <HelpTip label={metricLabel(label)}>{metricHelp(label)}</HelpTip>}
      </p>
      <Sensitive
        title={title ?? value}
        className="mt-1 block truncate text-xl font-semibold tabular-nums sm:text-2xl lg:text-3xl"
      >
        {value}
      </Sensitive>
      {delta !== undefined && (
        <Sensitive
          className={cn(
            "mt-3 block text-xs tabular-nums",
            significant
              ? positive
                ? "text-positive"
                : "text-negative"
              : "text-muted-foreground",
          )}
        >
          {positive ? "+" : "−"}
          {formatDelta(delta, deltaIsPoints)}
          {period ? ` vs ${period}` : null}
        </Sensitive>
      )}
    </div>
  );
}
