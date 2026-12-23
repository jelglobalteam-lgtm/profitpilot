import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { runDueAdSyncs } from "@/lib/ad-background-sync";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Sync automático de ads (cron Vercel, a cada 30 min).
 * Hoje + até 14 dias em falta/parciais por loja; throttle = intervalo ads.
 *
 * Protegido por CRON_SECRET (header `Authorization: Bearer <CRON_SECRET>`).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) {
    return NextResponse.json(
      { error: "CRON_SECRET não configurado." },
      { status: 500 },
    );
  }

  const auth = request.headers.get("authorization");
  const provided = auth?.replace(/^Bearer\s+/i, "") ?? "";

  if (!provided || !timingSafeStringEqual(provided, secret)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const result = await logCron("sync_anuncios", runDueAdSyncs, (r) => ({ ok: r.stores - r.failed, failed: r.failed }));
  if (!result) return NextResponse.json({ ok: true, paused: true });
  return NextResponse.json(
    { ok: true, ...result },
    { headers: { "Cache-Control": "no-store" } },
  );
}
