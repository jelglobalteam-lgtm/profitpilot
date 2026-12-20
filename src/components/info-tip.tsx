"use client";

import { useState } from "react";

/**
 * Explicação curta de um termo: um «i» ao lado do texto que se abre com um toque (telemóvel) ou com o rato
 * (computador). Fecha com outro toque.
 */
export function InfoTip({ text, label = "O que é isto?" }: { text: string; label?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <span className="relative inline-block align-middle">
      <button
        type="button"
        aria-label={label}
        aria-expanded={open}
        title={text}
        onClick={() => setOpen((v) => !v)}
        className="ml-1 inline-flex h-4 w-4 items-center justify-center rounded-full border border-muted-foreground/60 text-[10px] font-semibold leading-none text-muted-foreground hover:bg-muted"
      >
        i
      </button>
      {open && (
        <span role="note" className="absolute left-0 top-5 z-20 block w-64 rounded-md border border-border bg-background p-2 text-xs font-normal text-foreground shadow-lg">
          {text}
        </span>
      )}
    </span>
  );
}
