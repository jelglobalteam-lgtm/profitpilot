import Link from "next/link";
import { CirclePause } from "lucide-react";

/** Aviso em todas as páginas enquanto o botão «Parar tudo» estiver ligado. */
export function AutomationPauseBanner({ since, byName }: { since: string; byName: string }) {
  return (
    <div role="status" className="border-b border-negative/30 bg-negative/10 px-4 py-2.5 md:px-6">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <p className="flex items-start gap-2 text-sm text-foreground">
          <CirclePause aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-negative" />
          <span>
            <span className="font-medium text-negative">Tudo parado</span>
            {byName && <> por {byName}</>} a {since}. O que aprovar só sai depois de retomar.
          </span>
        </p>
        <Link
          href="/definicoes#parar-tudo"
          className="shrink-0 rounded-lg border border-negative/40 bg-surface px-3 py-1.5 text-sm font-medium text-negative hover:bg-muted"
        >
          Ver
        </Link>
      </div>
    </div>
  );
}
