"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import { ChevronDown, LoaderCircle } from "lucide-react";
import { AttentionBang } from "@/components/attention-bang";
import { TAP_PRESS } from "@/lib/ui-press";
import { cn } from "@/lib/utils";

export type PageTab = {
  id: string;
  label: string;
  badge?: ReactNode;
  /** Há algo por fazer neste separador: no telemóvel, o botão «Mais» mostra o «!» se ele estiver lá dentro. */
  attention?: boolean;
};

/**
 * Separadores de uma página. Com `mobilePrimary`, no telemóvel só esses (e o que estiver aberto) ficam à vista;
 * os outros vão para um botão «Mais», para nada ficar cortado nem obrigar a deslizar para o lado.
 */
export function PageTabs({
  tabs,
  active,
  onChange,
  ariaLabel = "Secções",
  mobilePrimary,
  opening = null,
}: {
  tabs: PageTab[];
  active: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
  mobilePrimary?: string[];
  /** Separador que leva a outra página, ainda a abrir: mostra-se logo que o toque contou. */
  opening?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const moreRef = useRef<HTMLDivElement>(null);
  const isPrimary = (t: PageTab) => !mobilePrimary || mobilePrimary.includes(t.id);
  // Separador aberto que está dentro de «Mais»: o botão mostra o nome dele, sublinhado, para a linha não transbordar.
  const activeHidden = mobilePrimary && !mobilePrimary.includes(active) ? tabs.find((t) => t.id === active) : undefined;
  const hidden = mobilePrimary ? tabs.filter((t) => !isPrimary(t)) : [];

  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent | TouchEvent) => {
      if (moreRef.current && !moreRef.current.contains(e.target as Node)) setOpen(false);
    };
    const esc = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", close);
    document.addEventListener("touchstart", close);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("mousedown", close);
      document.removeEventListener("touchstart", close);
      document.removeEventListener("keydown", esc);
    };
  }, [open]);

  const tabClass = (on: boolean) =>
    cn(
      "inline-flex shrink-0 items-center gap-1.5 border-b-2 px-2.5 py-2 text-sm font-medium active:text-foreground sm:px-3",
      TAP_PRESS,
      on ? "border-accent text-foreground" : "border-transparent text-muted-foreground hover:text-foreground",
    );

  return (
    <nav aria-label={ariaLabel} className={cn("relative flex gap-1 border-b border-border pb-px", mobilePrimary ? "sm:overflow-x-auto" : "overflow-x-auto")}>
      {tabs.map((t) => (
        <button
          key={t.id}
          type="button"
          onClick={() => onChange(t.id)}
          aria-busy={opening === t.id || undefined}
          className={cn(tabClass(active === t.id), opening === t.id && "border-accent text-foreground", !isPrimary(t) && "hidden sm:inline-flex")}
        >
          {t.label}
          {opening === t.id ? <LoaderCircle role="status" aria-label="A abrir" className="h-4 w-4 animate-spin text-accent motion-reduce:animate-none" /> : t.badge}
        </button>
      ))}
      {hidden.length > 0 && (
        <div ref={moreRef} className="ml-auto flex min-w-0 sm:hidden">
          <button
            type="button"
            aria-expanded={open}
            aria-haspopup="menu"
            onClick={() => setOpen((o) => !o)}
            className={cn(tabClass(Boolean(activeHidden)), "min-w-0 shrink")}
          >
            <span className="min-w-0 truncate">{activeHidden ? activeHidden.label : "Mais"}</span>
            {hidden.some((t) => t.attention && t.id !== active) && <AttentionBang />}
            <ChevronDown className={cn("h-4 w-4 transition-transform", open && "rotate-180")} />
          </button>
          {open && (
            <div
              role="menu"
              className="absolute right-0 top-full z-40 mt-1 w-56 rounded-lg border border-border bg-surface p-1 shadow-lg"
            >
              {hidden.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  role="menuitem"
                  onClick={() => {
                    setOpen(false);
                    onChange(t.id);
                  }}
                  className="flex w-full items-center justify-between gap-2 rounded-md px-3 py-2.5 text-left text-sm hover:bg-muted active:bg-muted"
                >
                  <span>{t.label}</span>
                  <span className="flex items-center gap-1.5">{t.badge}</span>
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </nav>
  );
}

export function PageTabCard({ children }: { children: ReactNode }) {
  return (
    <div className="rounded-lg border border-border bg-surface p-4 sm:p-5">
      {children}
    </div>
  );
}
