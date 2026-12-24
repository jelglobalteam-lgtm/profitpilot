import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { sendNightlyList } from "@/lib/mia-daily-list-send";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Lista diária para a Mia, meia hora antes da hora limite dela. Protegido por CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const result = await logCron("mia_lista", () => sendNightlyList(), (x) => ({ ok: x.queued, failed: 0 }));
  return NextResponse.json({ ok: true, ...(result ?? { paused: true }) }, { headers: { "Cache-Control": "no-store" } });
}
