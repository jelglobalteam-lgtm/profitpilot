"use client";

import { useEffect, useId, useRef, useState } from "react";
import { cn } from "@/lib/utils";

/**
 * Ícone "?" ao lado de um termo: no computador abre ao passar o rato, no telemóvel ao tocar.
 * Fecha ao tocar fora, com Escape ou ao tocar outra vez. Explica o termo em linguagem simples.
 * É a única peça de ajuda da app: usar sempre esta para explicar um número ou um termo.
 */
export function HelpTip({
  label,
  children,
  align = "start",
  className,
}: {
  /** Termo explicado: título da caixa. Sem ele, a caixa mostra só a explicação. */
  label?: string;
  children: React.ReactNode;
  align?: "start" | "end";
  className?: string;
}) {
  const [open, setOpen] = useState(false);
  const [pinned, setPinned] = useState(false);
  const [pos, setPos] = useState<{ left: number; top: number } | null>(null);
  const ref = useRef<HTMLSpanElement>(null);
  const btn = useRef<HTMLButtonElement>(null);

  // A caixa fica sempre dentro do ecrã, mesmo com o "?" encostado à direita no telemóvel.
  const show = (on: boolean) => {
    if (on && btn.current) {
      const r = btn.current.getBoundingClientRect();
      const width = Math.min(288, window.innerWidth - 16);
      const left = Math.max(8, Math.min(align === "end" ? r.right - width : r.left, window.innerWidth - width - 8));
      setPos({ left, top: r.bottom + 6 });
    }
    setOpen(on);
  };
  const id = useId();

  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) {
        setOpen(false);
        setPinned(false);
      }
    };
    const close = () => {
      setOpen(false);
      setPinned(false);
    };
    window.addEventListener("scroll", close, true);
    const esc = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        setPinned(false);
      }
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", esc);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", esc);
      window.removeEventListener("scroll", close, true);
    };
  }, [open]);

  return (
    <span
      ref={ref}
      className={cn("relative inline-flex align-middle", className)}
      onPointerEnter={(e) => e.pointerType === "mouse" && show(true)}
      onPointerLeave={(e) => e.pointerType === "mouse" && !pinned && setOpen(false)}
    >
      <button
        ref={btn}
        type="button"
        aria-label={label ? `O que é: ${label}` : "O que significa"}
        aria-expanded={open}
        aria-describedby={open ? id : undefined}
        onClick={() => {
          const next = !pinned;
          setPinned(next);
          show(next);
        }}
        className="ml-1 inline-flex h-5 w-5 items-center justify-center rounded-full border border-border text-[11px] font-semibold text-muted-foreground hover:border-accent hover:text-accent focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent"
      >
        ?
      </button>
      {open && pos && (
        <span
          id={id}
          role="tooltip"
          style={{ left: pos.left, top: pos.top, width: "min(18rem, calc(100vw - 1rem))" }}
          className="fixed z-50 rounded-lg border border-border bg-surface p-3 text-left text-xs font-normal leading-relaxed text-foreground shadow-lg"
        >
          {label && <span className="mb-1 block font-medium">{label}</span>}
          {children}
        </span>
      )}
    </span>
  );
}
