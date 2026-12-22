"use client";

import { useEffect, useState } from "react";

/** Campos com texto escrito e ainda não guardado, em qualquer parte da página. */
const unsaved = new Set<symbol>();
let ask: ((leave: () => void) => void) | null = null;

/** Declara que este bloco tem (ou deixou de ter) texto por guardar. */
export function useUnsavedText(dirty: boolean) {
  useEffect(() => {
    if (!dirty) return;
    const key = Symbol();
    unsaved.add(key);
    return () => {
      unsaved.delete(key);
    };
  }, [dirty]);
}

/** Para botões que fecham o que está aberto: se houver texto por guardar, pergunta primeiro. */
export function leaveUnsaved(leave: () => void) {
  if (unsaved.size > 0 && ask) ask(leave);
  else leave();
}

/** Uma vez no layout: faz a pergunta e trata de todas as ligações da app, sem ter de mexer em cada uma. */
export function UnsavedTextGuard() {
  const [leave, setLeave] = useState<{ run: () => void } | null>(null);

  useEffect(() => {
    ask = (run) => setLeave({ run });
    let confirmed = false;
    const onClick = (e: MouseEvent) => {
      if (confirmed || unsaved.size === 0 || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = e.target instanceof Element ? e.target.closest("a") : null;
      if (!link?.href || (link.target && link.target !== "_self") || link.hasAttribute("download") || link.origin !== window.location.origin) return;
      e.preventDefault();
      e.stopPropagation();
      setLeave({
        run: () => {
          confirmed = true;
          link.click();
          confirmed = false;
        },
      });
    };
    // Fechar ou recarregar a página: aqui só o navegador pode perguntar.
    const onUnload = (e: BeforeUnloadEvent) => {
      if (unsaved.size > 0) e.preventDefault();
    };
    window.addEventListener("click", onClick, true);
    window.addEventListener("beforeunload", onUnload);
    return () => {
      ask = null;
      window.removeEventListener("click", onClick, true);
      window.removeEventListener("beforeunload", onUnload);
    };
  }, []);

  useEffect(() => {
    if (!leave) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setLeave(null);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [leave]);

  if (!leave) return null;
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-black/50 p-4" onClick={() => setLeave(null)}>
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="unsaved-title"
        aria-describedby="unsaved-text"
        className="w-full max-w-sm space-y-3 rounded-lg border border-border bg-surface p-4"
        onClick={(e) => e.stopPropagation()}
      >
        <h2 id="unsaved-title" className="text-base font-semibold">Tem texto por guardar</h2>
        <p id="unsaved-text" className="text-sm">Se sair agora, perde o que escreveu.</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button
            type="button"
            onClick={() => {
              setLeave(null);
              leave.run();
            }}
            className="rounded-lg border border-border px-3 py-2 text-sm font-medium hover:bg-muted active:bg-muted"
          >
            Sair sem guardar
          </button>
          <button
            type="button"
            autoFocus
            onClick={() => setLeave(null)}
            className="rounded-lg bg-accent px-3 py-2 text-sm font-medium text-accent-foreground active:opacity-80"
          >
            Continuar a escrever
          </button>
        </div>
      </div>
    </div>
  );
}
