import { NextResponse } from "next/server";
import { recordRun } from "@/lib/automation-log";
import { runWatch } from "@/lib/automation-watch";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

/** Vigia das automações, de 15 em 15 minutos quando ligado em vercel.json. Protegido por CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const at = new Date();
  try {
    const { errors, ...out } = await runWatch(at);
    return NextResponse.json({ ok: !errors.length, ...out }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    await recordRun("vigia", { runId: at.toISOString(), at, ok: 0, failed: 1, error: e instanceof Error ? e.message : "erro" });
    throw e;
  }
}
