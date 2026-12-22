import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loadFailureReport } from "@/lib/failure-checks";
import { summarize } from "@/lib/failure-checks-core";
import { HelpTip } from "@/components/help-tip";

export const metadata: Metadata = { title: "Controlo · Operação" };
export const dynamic = "force-dynamic";

const day = (d: Date | null) =>
  d ? new Date(d).toLocaleDateString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" }) : "sem data";

/** O que está a falhar sem ninguém ter dado por isso. Só mostra: quem trata é o Chefe, que lê a mesma lista pelo conector. */
export default async function ControloPage() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  const s = summarize(await loadFailureReport(user.workspaceId), new Date());

  return (
    <div className="mx-auto max-w-4xl space-y-4">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">
          O que está a falhar
          <HelpTip label="O que está a falhar">
            De 15 em 15 minutos, a app compara o que ficou prometido ou por fazer com o que foi feito. Quem trata desta
            lista é o Chefe. O que precisar de uma decisão sua aparece em «Para decidir».
          </HelpTip>
        </h1>
        <p className="mt-1 text-sm text-muted-foreground">{s.headline}</p>
      </div>

      {s.warnings.length > 0 && (
        <ul role="status" className="space-y-1 rounded-lg border border-negative bg-surface p-4 text-sm text-negative">
          {s.warnings.map((w) => (
            <li key={w}>{w}</li>
          ))}
        </ul>
      )}

      {s.groups.length === 0 && !s.stale && s.warnings.length === 0 && (
        <p className="rounded-lg border border-border bg-surface p-4 text-sm">Nada a falhar na última verificação.</p>
      )}

      {s.groups.map((g) => (
        <section key={g.check} className="space-y-2 rounded-lg border border-border bg-surface p-4">
          <h2 className="text-base font-semibold">
            {g.label} <span className="font-normal text-muted-foreground">({g.items.length})</span>
          </h2>
          <p className="text-sm text-muted-foreground">{g.action}</p>
          <ul className="flex flex-wrap gap-2 text-sm">
            {g.items.map((i) => (
              <li key={i.key} className="rounded-md border border-border px-2 py-1">
                <span className="font-medium">{i.ref}</span>
                <span className="text-muted-foreground">
                  {i.store ? ` · ${i.store}` : ""} · {day(i.since)}
                </span>
              </li>
            ))}
          </ul>
        </section>
      ))}

      {s.dismissed.length > 0 && (
        <details className="rounded-lg border border-border bg-surface p-4 text-sm">
          <summary className="cursor-pointer text-muted-foreground">Verificadas e postas de lado ({s.dismissed.length})</summary>
          <ul className="mt-2 space-y-1">
            {s.dismissed.map((i) => (
              <li key={i.key}>
                <span className="font-medium">{i.ref}</span> <span className="text-muted-foreground">{i.reason}</span>
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}
