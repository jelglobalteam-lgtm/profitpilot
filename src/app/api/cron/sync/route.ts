import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { runDueSyncs } from "@/lib/auto-sync";
import { closeShippingProtection } from "@/lib/protection-close";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Endpoint único de sync automático (Vercel Cron ou agendador externo).
 * Um pedido sincroniza todas as lojas em falta — intervalo global (30 min).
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

  const startedAt = new Date();
  const result = await logCron("sync_vendas", runDueSyncs, (r) => ({ ok: r.synced, failed: r.failed }));
  // Depois das vendas, para nunca lhes tirar tempo.
  await closeShippingProtection(startedAt);
  if (!result) return NextResponse.json({ ok: true, paused: true });
  return NextResponse.json(
    { ok: true, ...result },
    { headers: { "Cache-Control": "no-store" } },
  );
}
