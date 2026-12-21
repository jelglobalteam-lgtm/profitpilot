"use client";

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Info } from "lucide-react";
import { cn } from "@/lib/utils";

/**
 * Pequeno "i" ao lado de um número ou termo que explica o que significa. No computador abre ao
 * passar o rato; no telemóvel abre e fecha com um toque. Fecha com Escape ou ao tocar fora.
 * Usar para dizer o que um valor quer dizer e de onde vem, em uma ou duas frases.
 */
export function InfoTip({ children, label = "O que significa", align = "left", className }: { children: React.ReactNode; label?: string; align?: "left" | "right"; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  // Aberto pelo rato: o clique que se segue não o deve fechar.
  const hovered = useRef(false);
  const pop = useRef<HTMLSpanElement>(null);
  // Desvio para a caixa não sair do ecrã no telemóvel.
  const [shift, setShift] = useState(0);
  useLayoutEffect(() => {
    const el = pop.current;
    if (!open || !el) return;
    const r = el.getBoundingClientRect();
    const margin = 8;
    const dx = r.right > window.innerWidth - margin ? window.innerWidth - margin - r.right : r.left < margin ? margin - r.left : 0;
    if (dx) setShift(dx);
  }, [open]);
  const id = useId();
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !ref.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", close);
    document.addEventListener("keydown", close);
    return () => {
      document.removeEventListener("pointerdown", close);
      document.removeEventListener("keydown", close);
    };
  }, [open]);
  return (
    <span
      ref={ref}
      className={cn("relative inline-flex align-middle", className)}
      onPointerEnter={(e) => {
        if (e.pointerType !== "mouse") return;
        hovered.current = true;
        setOpen(true);
      }}
      onPointerLeave={(e) => {
        if (e.pointerType !== "mouse") return;
        hovered.current = false;
        setOpen(false);
      }}
    >
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          setShift(0);
          setOpen((v) => (hovered.current ? true : !v));
        }}
        className="-m-2 inline-flex h-8 w-8 items-center justify-center rounded-full text-muted-foreground hover:text-foreground focus-visible:outline-2 focus-visible:outline-accent"
      >
        <Info className="h-3.5 w-3.5" aria-hidden />
      </button>
      {open ? (
        <span
          ref={pop}
          id={id}
          role="tooltip"
          style={shift ? { transform: `translateX(${shift}px)` } : undefined}
          className={cn(
            "absolute top-full z-30 mt-1 w-64 max-w-[80vw] rounded-lg border border-border bg-surface p-3 text-left text-xs font-normal normal-case leading-relaxed tracking-normal text-foreground shadow-sm",
            align === "right" ? "right-0" : "left-0",
          )}
        >
          {children}
        </span>
      ) : null}
    </span>
  );
}
