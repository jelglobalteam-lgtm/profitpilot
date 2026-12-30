"use client";

import Link, { useLinkStatus } from "next/link";
import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { usePathname } from "next/navigation";
import { BellRing, ChevronRight, Info, LoaderCircle } from "lucide-react";
import { pendingHref, type PendingBoardData } from "@/lib/cs-pending-items";
import { PENDING_CHANGED_EVENT, REOPEN_TAB_EVENT, samePageTarget, showArrival } from "@/lib/reopen-tab";
import { TAP_PRESS } from "@/lib/ui-press";
import { cn } from "@/lib/utils";

const MIN_REREAD_MS = 60_000;

/** Altura da faixa na última contagem, neste navegador: é o lugar a guardar enquanto se conta de novo (0 = não havia nada). */
const HEIGHT_KEY = "para-decidir-altura";
function lastHeight(): number | null {
  try {
    const saved = window.localStorage.getItem(HEIGHT_KEY);
    return saved === null ? null : Math.min(Math.max(Number(saved) || 0, 0), 400);
  } catch {
    return null;
  }
}
const never = () => () => {};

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

/** Quadro em todas as páginas com o que precisa de uma decisão do Emanuel. O trabalho das rotinas não aparece aqui. */
export function CsPendingBanner() {
  /** null: ainda não se contou. */
  const [board, setBoard] = useState<PendingBoardData | null>(null);
  const [failed, setFailed] = useState(false);
  const pathname = usePathname();
  const strip = useRef<HTMLDivElement>(null);
  const reload = useRef<(() => void) | null>(null);
  const readAt = useRef(0);

  useEffect(() => {
    let alive = true;
    async function load() {
      readAt.current = Date.now();
      try {
        const r = await fetch("/api/cs-pending", { cache: "no-store" });
        if (!r.ok) throw new Error(String(r.status));
        const j = (await r.json()) as Partial<PendingBoardData>;
        if (!alive) return;
        setFailed(false);
        setBoard({ items: j.items ?? [], notForYou: j.notForYou ?? [] });
      } catch {
        // Sem rede: mantém o último estado e volta a tentar na página seguinte.
        readAt.current = 0;
        if (alive) setFailed(true);
      }
    }
    load();
    reload.current = load;
    const t = setInterval(load, 5 * 60_000);
    window.addEventListener(PENDING_CHANGED_EVENT, load);
    return () => {
      alive = false;
      clearInterval(t);
      window.removeEventListener(PENDING_CHANGED_EVENT, load);
    };
  }, []);

  // Ao mudar de página só se conta de novo passado um minuto: a contagem é pesada e atrasava a página pedida.
  // Uma decisão conta logo (PENDING_CHANGED_EVENT).
  useEffect(() => {
    if (Date.now() - readAt.current > MIN_REREAD_MS) reload.current?.();
  }, [pathname]);

  useEffect(() => {
    if (!board || !strip.current) return;
    try {
      window.localStorage.setItem(HEIGHT_KEY, String(strip.current.offsetHeight));
    } catch {
      // Sem armazenamento no navegador: guarda-se o lugar de uma linha.
    }
  }, [board]);

  return board ? (
    <div ref={strip}>
      <PendingBoard board={board} key={pathname} />
    </div>
  ) : (
    <PendingCounting failed={failed} />
  );
}

const STRIP = "border-b border-border bg-surface px-3 py-2 sm:px-4 sm:py-2.5 md:px-6";

/**
 * Guarda o lugar da faixa enquanto se conta, com a altura da última vez: ao chegar tarde, empurrava a página para baixo e o toque
 * que ia para um botão caía ao lado (30/12/2026).
 */
export function PendingCounting({ failed = false }: { failed?: boolean }) {
  const height = useSyncExternalStore(never, lastHeight, () => null);
  if (height === 0) return null;
  return (
    <div className={STRIP} style={height ? { minHeight: height } : undefined}>
      <div role="status" className="mx-auto flex max-w-7xl items-center gap-2 text-sm font-medium sm:gap-4">
        <span className="flex shrink-0 items-center gap-2">
          <BellRing aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
          Para decidir
        </span>
        <span className="inline-flex items-center gap-2 border border-transparent py-1 font-normal text-muted-foreground sm:py-1.5">
          {!failed && <LoaderCircle aria-hidden className="h-3.5 w-3.5 animate-spin" />}
          {failed ? "Não foi possível contar." : "A contar…"}
        </span>
      </div>
    </div>
  );
}

/**
 * Ligação do quadro. Se a página de destino já está aberta, mostra logo o separador (ou o bloco) pedido, sem esperar
 * pelo servidor: antes, tocar numa linha do separador onde já se estava não fazia nada visível.
 */
function PendingLink({ tab, item, onClick, title, className, children }: { tab: string; /** Linha do quadro: a lista abre só com o que ela conta. */ item?: string; onClick?: () => void; title?: string; className: string; children: ReactNode }) {
  const href = pendingHref(tab, item);
  return (
    <Link
      href={href}
      title={title}
      className={className}
      onClick={onClick}
      onNavigate={(e) => {
        const here = samePageTarget(href, window.location);
        if (!here) return;
        e.preventDefault();
        window.history.pushState(null, "", here.url);
        if (here.hash) showArrival(document.getElementById(here.hash));
        else window.dispatchEvent(new Event(REOPEN_TAB_EVENT));
      }}
    >
      {children}
    </Link>
  );
}

/** Seta da linha; enquanto a página pedida não abre, roda no lugar dela o sinal de espera (mesmo tamanho). */
function LinkArrow() {
  const { pending } = useLinkStatus();
  return pending ? (
    <LoaderCircle aria-label="A abrir" className="h-3.5 w-3.5 animate-spin text-accent" />
  ) : (
    <ChevronRight className="h-3.5 w-3.5 text-muted-foreground group-hover:text-foreground" />
  );
}

function Explanation({ board, onClose }: { board: PendingBoardData; onClose: () => void }) {
  return (
    <div className="mt-2 rounded-lg border border-border bg-background p-3 text-sm">
      <p>
        Aqui só aparece o que precisa de uma decisão sua. Toque numa linha para ir direto à lista: escolha um caso e
        o email abre ao lado (no telemóvel, em ecrã inteiro).
      </p>
      {board.notForYou.length > 0 && (
        <>
          <p className="mt-3 text-xs font-medium text-muted-foreground">Existe, mas não precisa de si</p>
          <ul className="mt-1 space-y-1">
            {board.notForYou.map((n) => (
              <li key={n.key}>
                <PendingLink tab={n.tab} onClick={onClose} className="text-muted-foreground hover:text-foreground active:text-foreground">
                  <span className="tabular-nums">{n.count}</span> {n.label}
                </PendingLink>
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
  return (
    <div className={STRIP}>
      <div className="mx-auto max-w-7xl">
        {/* No telemóvel fica numa só linha que desliza de lado (a ponta esbatida mostra que há mais), para a lista da página caber no primeiro ecrã. */}
        <div className="-my-1 flex flex-nowrap items-center gap-x-2 overflow-x-auto overscroll-x-contain py-1 pr-8 [mask-image:linear-gradient(to_right,black_80%,transparent)] [scrollbar-width:none] sm:my-0 sm:gap-4 sm:overflow-visible sm:py-0 sm:pr-0 sm:[mask-image:none]">
          <div className="flex shrink-0 items-center gap-2 text-sm font-medium text-foreground">
            <BellRing aria-hidden className="bell-ring h-4 w-4 shrink-0 text-warning" />
            Para decidir
            {/* No telemóvel a linha desliza de lado: o total diz quantas coisas há, mesmo as que ficam fora do ecrã. */}
            {board.items.length > 1 && (
              <span className="rounded-full bg-muted px-1.5 text-xs font-semibold tabular-nums text-muted-foreground sm:hidden">
                {board.items.reduce((n, i) => n + i.count, 0)}
                <span className="sr-only"> no total</span>
              </span>
            )}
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
          <ul className="contents sm:flex sm:flex-wrap sm:gap-2">
            {board.items.map((i) => {
              const wait = waitingFor(i.oldestAt);
              return (
                <li key={i.key} className="max-sm:shrink-0">
                  <PendingLink
                    tab={i.tab}
                    item={i.key}
                    title={`${i.count} ${i.label}: ${i.hint}`}
                    className={cn(
                      TAP_PRESS,
                      "group inline-flex items-center gap-1.5 rounded-lg max-sm:whitespace-nowrap border border-border bg-background px-2.5 py-1 text-sm text-foreground hover:bg-muted active:border-accent active:bg-muted sm:gap-2 sm:px-3 sm:py-1.5",
                    )}
                  >
                    <span className="font-semibold tabular-nums text-accent">{i.count}</span>
                    <span>{i.label}</span>
                    <span className="hidden text-xs text-muted-foreground lg:inline">{i.hint}</span>
                    {wait && (
                      <span className="text-xs text-muted-foreground">
                        · <span className="hidden sm:inline">o mais antigo </span>
                        <span className="sm:hidden">{wait.replace(/^há /, "")}</span>
                        <span className="hidden sm:inline">{wait}</span>
                      </span>
                    )}
                    <LinkArrow />
                  </PendingLink>
                </li>
              );
            })}
          </ul>
        </div>
        {open === "info" && <Explanation board={board} onClose={() => setOpen(null)} />}
      </div>
    </div>
  );
}
