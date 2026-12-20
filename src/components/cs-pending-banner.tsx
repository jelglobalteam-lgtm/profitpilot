"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { ArrowRight, BellRing, ChevronDown, Info } from "lucide-react";
import type { PendingBoardData, PendingItem } from "@/lib/cs-pending-items";
import { cn } from "@/lib/utils";

const EMPTY: PendingBoardData = { items: [], notForYou: [] };

/** "há 3 h", "há 2 dias": quanto tempo o pedido mais antigo espera. */
export function waitingFor(at: string | null, now = Date.now()): string | null {
  if (!at) return null;
  const mins = Math.max(0, Math.round((now - new Date(at).getTime()) / 60_000));
  if (mins < 60) return `há ${mins} min`;
  const h = Math.round(mins / 60);
  if (h < 24) return `há ${h} h`;
  const d = Math.round(h / 24);
  return `há ${d} ${d === 1 ? "dia" : "dias"}`;
}

const tabHref = (tab: string) => `/operacao/atendimento?tab=${tab}`;

/** Quadro em todas as páginas com o que precisa de uma decisão do Emanuel. O trabalho das rotinas não aparece aqui. */
export function CsPendingBanner() {
  const [board, setBoard] = useState<PendingBoardData>(EMPTY);
  const pathname = usePathname();

  useEffect(() => {
    let alive = true;
    async function load() {
      try {
        const r = await fetch("/api/cs-pending", { cache: "no-store" });
        if (!r.ok) return;
        const j = (await r.json()) as Partial<PendingBoardData>;
        if (alive) setBoard({ items: j.items ?? [], notForYou: j.notForYou ?? [] });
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

  return <PendingBoard board={board} key={pathname} />;
}

function Details({ item, onClose }: { item: PendingItem; onClose: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-background p-3">
      <ul className="divide-y divide-border">
        {item.details.map((d, n) => (
          <li key={n} className="flex flex-col gap-0.5 py-2 text-sm first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:gap-3">
            <span className="shrink-0 font-medium tabular-nums">{d.ref}</span>
            <span className="min-w-0 flex-1 text-muted-foreground">{d.text}</span>
            {d.at && <span className="shrink-0 text-xs text-muted-foreground">{waitingFor(d.at)}</span>}
          </li>
        ))}
      </ul>
      <div className="mt-3 flex items-center justify-between gap-2">
        <span className="text-xs text-muted-foreground">
          {item.count > item.details.length ? `Mais ${item.count - item.details.length} no separador.` : ""}
        </span>
        <Link
          href={tabHref(item.tab)}
          onClick={onClose}
          className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-accent px-3 text-sm font-medium text-accent-foreground hover:opacity-90"
        >
          Abrir e decidir
          <ArrowRight className="h-4 w-4" />
        </Link>
      </div>
    </div>
  );
}

function Explanation({ board, onClose }: { board: PendingBoardData; onClose: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-background p-3 text-sm">
      <p>
        Aqui só aparece o que precisa de uma decisão sua. Toque numa linha para ver os primeiros casos e há quanto tempo
        esperam.
      </p>
      {board.notForYou.length > 0 && (
        <>
          <p className="mt-3 text-xs font-medium text-muted-foreground">Existe, mas não precisa de si</p>
          <ul className="mt-1 space-y-1">
            {board.notForYou.map((n) => (
              <li key={n.key}>
                <Link href={tabHref(n.tab)} onClick={onClose} className="text-muted-foreground hover:text-foreground">
                  <span className="tabular-nums">{n.count}</span> {n.label}
                </Link>
              </li>
            ))}
          </ul>
        </>
      )}
    </div>
  );
}

/** Parte visual do quadro (sem pedidos à API). */
export function PendingBoard({ board, initialOpen = null }: { board: PendingBoardData; initialOpen?: string | null }) {
  const [open, setOpen] = useState<string | null>(initialOpen);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open]);

  if (board.items.length === 0) return null;
  const toggle = (k: string) => setOpen((o) => (o === k ? null : k));
  const openItem = board.items.find((i) => i.key === open) ?? null;
  return (
    <div className="border-b border-border bg-surface px-4 py-2.5 md:px-6">
      <div className="mx-auto max-w-7xl">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:gap-4">
          <div className="flex shrink-0 items-center gap-2 text-sm font-medium text-foreground">
            <BellRing className="h-4 w-4 shrink-0 text-muted-foreground" />
            Para decidir
            <button
              type="button"
              onClick={() => toggle("info")}
              aria-expanded={open === "info"}
              aria-label="O que é este quadro"
              title="O que é este quadro"
              className={cn(
                "rounded-full p-0.5 text-muted-foreground hover:bg-muted hover:text-foreground",
                open === "info" && "bg-muted text-foreground",
              )}
            >
              <Info className="h-4 w-4" />
            </button>
          </div>
          <ul className="flex flex-wrap gap-2">
            {board.items.map((i) => {
              const wait = waitingFor(i.oldestAt);
              return (
                <li key={i.key}>
                  <button
                    type="button"
                    onClick={() => toggle(i.key)}
                    aria-expanded={open === i.key}
                    title={`${i.count} ${i.label}: ${i.hint}`}
                    className={cn(
                      "inline-flex items-center gap-2 rounded-lg border border-border bg-background px-3 py-1.5 text-sm text-foreground hover:bg-muted",
                      open === i.key && "bg-muted",
                    )}
                  >
                    <span className="font-semibold tabular-nums text-accent">{i.count}</span>
                    <span>{i.label}</span>
                    <span className="hidden text-xs text-muted-foreground lg:inline">{i.hint}</span>
                    {wait && <span className="text-xs text-muted-foreground">· o mais antigo {wait}</span>}
                    <ChevronDown className={cn("h-3.5 w-3.5 text-muted-foreground transition-transform", open === i.key && "rotate-180")} />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
        {openItem && <Details item={openItem} onClose={() => setOpen(null)} />}
        {open === "info" && <Explanation board={board} onClose={() => setOpen(null)} />}
      </div>
    </div>
  );
}
