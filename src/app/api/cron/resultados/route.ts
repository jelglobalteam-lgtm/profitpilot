import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { ACTIVITY_ROUTINE, RESULTS_ROUTINE, measureResults, queueActivitySummary } from "@/lib/collection-flow/results";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Resultados das coleções aos 7 e 14 dias, e o resumo do dia anterior. Protegido por CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  // Uma falha num não impede o outro. As duas ficam no registo de automatismos.
  const [results, summary] = await Promise.allSettled([
    logCron(RESULTS_ROUTINE, () => measureResults(), (r) => ({ ok: r.measured, failed: r.failed })),
    logCron(ACTIVITY_ROUTINE, () => queueActivitySummary(), (r) => ({ ok: r.queued, failed: 0 })),
  ]);
  const ok = results.status === "fulfilled" && summary.status === "fulfilled";
  const show = <T,>(r: PromiseSettledResult<T | null>) => (r.status === "rejected" ? { error: true } : (r.value ?? { paused: true }));
  return NextResponse.json({ ok, results: show(results), summary: show(summary) }, { status: ok ? 200 : 500, headers: { "Cache-Control": "no-store" } });
}
