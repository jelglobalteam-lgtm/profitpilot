import { NextResponse } from "next/server";
import { logCron, recordRun } from "@/lib/automation-log";
import { chargebackSecret, queueChargebackAlert } from "@/lib/chargeback-alert";
import { parseAlert, signatureOk } from "@/lib/chargeback-alert-core";
import { lisbonDay } from "@/lib/whatsapp-outbox-core";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const MAX_BODY = 100_000;

/** Uma linha por dia: quem não tem a chave não pode encher o registo. */
async function refuse(error: string, status: number) {
  const at = new Date();
  await recordRun("equipa_estornos", { runId: `recusado-${lisbonDay(at)}`, at, ok: 0, failed: 1, error });
  return NextResponse.json({ error }, { status });
}

/**
 * Alertas do Chargeback.io (evento alert.created), assinados com HMAC. Avisa o grupo da equipa e nunca reembolsa.
 * Uma falha nossa responde 500, para o envio poder ser repetido.
 */
export async function POST(request: Request) {
  const signature = request.headers.get("x-webhook-signature");
  if (!signature) return NextResponse.json({ error: "Falta a assinatura." }, { status: 401 });
  const raw = await request.text();
  if (raw.length > MAX_BODY) return NextResponse.json({ error: "Pedido demasiado grande." }, { status: 413 });
  let payload: Record<string, unknown>;
  try {
    const v: unknown = JSON.parse(raw);
    if (!v || typeof v !== "object" || Array.isArray(v)) throw new Error();
    payload = v as Record<string, unknown>;
  } catch {
    return NextResponse.json({ error: "JSON inválido." }, { status: 400 });
  }

  const secret = await chargebackSecret();
  if (!secret) return refuse("Falta a chave «Chargeback.io avisos» nos Acessos.", 503);
  if (!signatureOk(raw, payload, signature, secret)) return refuse("A assinatura não confere com a chave guardada nos Acessos.", 401);

  if (payload.event_type !== "alert.created") return NextResponse.json({ ok: true, skipped: "evento" });
  const alert = parseAlert(payload);
  if (!alert) return NextResponse.json({ error: "Alerta sem número." }, { status: 400 });

  try {
    const r = await logCron("equipa_estornos", () => queueChargebackAlert(alert), (x) => ({ ok: x.queued ? 1 : 0, failed: x.orderSearchFailed ? 1 : 0 }));
    return NextResponse.json(r ? { ok: true, queued: r.queued } : { ok: true, skipped: "parado" });
  } catch (e) {
    console.error("[webhook/chargeback]", e instanceof Error ? e.message : e);
    return NextResponse.json({ error: "Não foi possível guardar o aviso." }, { status: 500 });
  }
}
