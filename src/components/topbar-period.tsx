"use client";

import { Suspense } from "react";
import { usePathname } from "next/navigation";
import { PeriodSelector } from "@/components/period-selector";
import { useAppViewModeContext } from "@/components/app-view-mode-provider";

export function TopbarPeriodSelector({
  className,
  fullWidth,
}: {
  className?: string;
  fullWidth?: boolean;
}) {
  const { mode } = useAppViewModeContext();
  const pathname = usePathname();
  // Na Agência o período só muda os números da página Performance.
  if (mode === "operations" || (mode === "agency" && pathname !== "/agencia")) return null;
  return (
    <Suspense
      fallback={
        <span className="rounded-lg border border-border px-3 py-1.5 text-sm text-muted-foreground">
          Período
        </span>
      }
    >
      <PeriodSelector className={className} fullWidth={fullWidth} />
    </Suspense>
  );
}
