import { NextResponse } from "next/server";
import { logCron } from "@/lib/automation-log";
import { queueBerAlert } from "@/lib/ber-alert";
import { timingSafeStringEqual } from "@/lib/timing-safe";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/** Aviso diário no grupo da equipa: produtos com BER acima de 2. Protegido por CRON_SECRET. */
export async function GET(request: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "CRON_SECRET não configurado." }, { status: 500 });
  const provided = request.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  if (!provided || !timingSafeStringEqual(provided, secret)) return NextResponse.json({ error: "Não autorizado." }, { status: 401 });

  // «Com sucesso» conta as verificações feitas, mesmo sem produtos novos para avisar.
  const result = await logCron("equipa_ber", () => queueBerAlert(), (r) => ({ ok: 1, failed: r.failedStores }));
  return NextResponse.json({ ok: true, ...(result ?? { paused: true }) }, { headers: { "Cache-Control": "no-store" } });
}
