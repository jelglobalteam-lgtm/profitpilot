/** O quadro «Para decidir» pediu um separador da página que já está aberta (não há navegação a fazer). */
export const REOPEN_TAB_EVENT = "app:reopen-tab";

/** A página mostrou outros números (ex.: um caso acabado de decidir): o quadro «Para decidir» volta a contar. */
export const PENDING_CHANGED_EVENT = "app:pending-changed";

/**
 * Se a ligação leva à página que já está aberta, diz o que mostrar nela; senão devolve null (navegação normal).
 * Os outros parâmetros do endereço (ex.: ?store=) mantêm-se.
 */
export function samePageTarget(href: string, current: { pathname: string; search: string }): { url: string; hash: string } | null {
  const to = new URL(href, "http://app");
  if (to.pathname !== current.pathname) return null;
  const params = new URLSearchParams(current.search);
  // O filtro de outra linha do quadro não passa para esta ligação.
  params.delete("so");
  to.searchParams.forEach((v, k) => params.set(k, v));
  const qs = params.toString();
  return { url: `${to.pathname}${qs ? `?${qs}` : ""}${to.hash}`, hash: to.hash.slice(1) };
}

/** Leva o ecrã até ao bloco e realça-o por um instante: vê-se que o toque resultou mesmo quando já lá se estava. */
export function showArrival(el: HTMLElement | null, highlight: HTMLElement | null = el) {
  if (!el || !highlight) return;
  const calm = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  el.scrollIntoView({ block: "start", behavior: calm ? "auto" : "smooth" });
  highlight.animate(
    [
      { outline: "2px solid var(--accent)", outlineOffset: "4px", borderRadius: "8px", offset: 0 },
      { outline: "2px solid var(--accent)", outlineOffset: "4px", borderRadius: "8px", offset: 0.6 },
      { outline: "2px solid transparent", outlineOffset: "4px", borderRadius: "8px", offset: 1 },
    ],
    { duration: 1200, easing: "ease-out" },
  );
}
