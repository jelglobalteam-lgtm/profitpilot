"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { BellRing, ChevronRight } from "lucide-react";
import type { PendingItem as Item } from "@/lib/cs-pending-items";

/** Quadro em todas as páginas com o que precisa de uma decisão do Emanuel. O trabalho das rotinas não aparece aqui. */
export function CsPendingBanner() {
  const [items, setItems] = useState<Item[]>([]);
  const pathname = usePathname();

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const r = await fetch("/api/cs-pending", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as { items?: Item[] };
        if (alive) setItems(j.items ?? []);
      } catch {
        /* sem rede: mantém o último estado */
      }
    }
    load();
    const t = setInterval(load, 5 * 60_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [pathname]);

  return <PendingBoard items={items} />;
}

/** Parte visual do quadro (sem pedidos à API). */
export function PendingBoard({ items }: { items: Item[] }) {
  if (items.length === 0) return null;
  return (
    <div className="border-b border-border bg-surface px-4 py-2.5 md:px-6">
      <div className="mx-auto flex max-w-7xl flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
        <p className="flex shrink-0 items-center gap-2 text-sm font-medium text-foreground">
          <BellRing className="h-4 w-4 shrink-0 text-muted-foreground" />
          Para decidir
        </p>
        <ul className="flex flex-wrap gap-2">
          {items.map((i) => (
            <li key={i.key}>
              <Link
                href={`/operacao/atendimento?tab=${i.tab}`}
                title={`${i.count} ${i.label}: ${i.hint}`}
                className="group inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-muted"
              >
                <span className="font-semibold tabular-nums text-accent">{i.count}</span>
                <span>{i.label}</span>
                <span className="hidden text-xs text-muted-foreground lg:inline">{i.hint}</span>
                <ChevronRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-foreground" />
              </Link>
            </li>
          ))}
        </ul>
      </div>
    </div>
  );
}
