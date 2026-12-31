import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { RADAR_ROUTINE } from "@/lib/radar/core";
import { runScheduledRadar } from "@/lib/radar/run";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Radar de Anúncios, às segundas e quintas. Protegido por CRON_SECRET (header `Authorization: Bearer <CRON_SECRET>`). */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const result = await logCron(RADAR_ROUTINE, runScheduledRadar, (r) => ({ ok: r.found, failed: r.failed }));
  return NextResponse.json(result ? { ok: true, ...result } : { ok: true, paused: true }, { headers: { "Cache-Control": "no-store" } });
}
