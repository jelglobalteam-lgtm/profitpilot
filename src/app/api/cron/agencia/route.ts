import { NextResponse } from "next/server";
import { AGENCY_ROUTINE, runAgency } from "@/lib/agency/run";
import { logCron } from "@/lib/automation-log";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Passagem da manhã da Agência: decisões das campanhas e lançamento das entregas aprovadas. Só trabalha nas lojas
 * ligadas na Agência. Protegido por CRON_SECRET (header `Authorization: Bearer <CRON_SECRET>`).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  const result = await logCron(AGENCY_ROUTINE, runAgency, (r) => ({ ok: r.stores, failed: r.failed }));
  if (!result) return NextResponse.json({ ok: true, paused: true });
  return NextResponse.json({ ok: true, ...result }, { headers: { "Cache-Control": "no-store" } });
}
