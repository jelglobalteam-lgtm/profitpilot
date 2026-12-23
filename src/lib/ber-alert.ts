import "server-only";
import { ALERT_FILTER_BER, REPEAT_DAYS, berAlertText, pickAlerts } from "@/lib/ber-alert-core";
import { loadSoldCells } from "@/lib/ber-pricing";
import { connectToDatabase } from "@/lib/db";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { DEFAULT_APP_URL } from "@/lib/team-reminders";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { lisbonDay } from "@/lib/whatsapp-outbox-core";
import { BerAlertSent } from "@/models/BerAlertSent";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

const tableLink = (storeId: string) => `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/produtos/ber/precos?store=${storeId}&period=7d&regra=ber&ber=${ALERT_FILTER_BER}`;

/** Uma vez por dia: se houver produtos novos com BER acima de 2, põe na fila do grupo da equipa quantos são e a ligação. Só avisa, nunca muda preços. */
export async function queueBerAlert(now = new Date()): Promise<{ queued: number; failedStores: number }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId teamChatJid").lean();
  if (!bridge?.teamChatJid) return { queued: 0, failedStores: 0 };
  const workspaceId = bridge.workspaceId;
  const ref = `ber|${lisbonDay(now)}`;
  if (await WhatsAppOutbox.exists({ workspaceId, kind: "ber", ref })) return { queued: 0, failedStores: 0 };

  const { cells, failed } = await loadSoldCells(String(workspaceId), { period: "7d" });
  const sent = await BerAlertSent.find({ workspaceId, at: { $gt: new Date(now.getTime() - REPEAT_DAYS * 86_400_000) } }).lean();
  // Uma mensagem cancelada por uma paragem, ou que falhou, não chegou ao grupo.
  const lost = new Set(
    (await WhatsAppOutbox.find({ _id: { $in: sent.map((s) => s.outboxId) }, status: { $in: ["cancelada", "falhou"] } }).select("_id").lean()).map((o) => String(o._id)),
  );
  const alerted = sent.filter((s) => !lost.has(String(s.outboxId))).map((s) => ({ ...s, storeId: String(s.storeId) }));
  const alerts = pickAlerts(cells, alerted, now);
  const text = berAlertText(alerts, tableLink);
  if (!text) return { queued: 0, failedStores: failed };

  const r = await requestOutbox({ workspaceId, destino: "equipa", text, requestedBy: "precos", reason: `Produtos com BER acima de 2 (${alerts.length})`, kind: "ber", ref });
  if (!r.ok) throw new Error(r.error);
  await BerAlertSent.insertMany(
    alerts.map((a) => ({ workspaceId, storeId: a.storeId, productId: a.productId, price: a.price, cost: a.cost, outboxId: r.id, at: now })),
  );
  return { queued: 1, failedStores: failed };
}
