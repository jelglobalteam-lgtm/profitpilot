import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { claimBackup, runClaimedBackup } from "@/lib/db-backup/service";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 800;

/**
 * Cópia semanal da base de dados (cron da Vercel, domingo às 4:00 UTC).
 * Não faz nada enquanto o proprietário não a ligar em Definições, Cópias.
 *
 * Protegido por CRON_SECRET (header `Authorization: Bearer <CRON_SECRET>`).
 */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) {
    return NextResponse.json({ error: "Não autorizado." }, { status: 401 });
  }

  const claimed = await claimBackup();
  if (!claimed) return NextResponse.json({ ok: true, skipped: true });
  try {
    const m = (await logCron("copia", () => runClaimedBackup(claimed), () => ({ ok: 1, failed: 0 })))!;
    return NextResponse.json({ ok: true, id: m.id, collections: m.collections.length });
  } catch {
    return NextResponse.json({ error: "A cópia falhou." }, { status: 500 });
  }
}
