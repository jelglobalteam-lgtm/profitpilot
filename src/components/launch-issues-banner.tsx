import Link from "next/link";
import { TriangleAlert } from "lucide-react";

/** Aviso em todas as páginas quando a app não conseguiu lançar uma tarefa do Claude à hora marcada. */
export function LaunchIssuesBanner({ labels }: { labels: string[] }) {
  return (
    <div role="status" className="border-b border-warning/30 bg-warning/10 px-4 py-2.5 md:px-6">
      <div className="mx-auto flex max-w-7xl items-center justify-between gap-3">
        <p className="flex items-start gap-2 text-sm text-foreground">
          <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
          <span>
            <span className="font-medium">Sem arranque confirmado:</span> {labels.join(", ")}.
          </span>
        </p>
        <Link href="/operacao/automacoes" className="shrink-0 rounded-lg border border-warning/40 bg-surface px-3 py-1.5 text-sm font-medium hover:bg-muted">
          Ver
        </Link>
      </div>
    </div>
  );
}
