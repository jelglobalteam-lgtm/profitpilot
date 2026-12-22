import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import type { StoreGql } from "@/lib/mail/case-send";
import { orderParts } from "@/lib/primeflow";
import { SHIP_TOGETHER_MAX_ORDERS, asksShipTogether, planShipTogether, shipTogetherMessage, type ShipTogetherOrder } from "@/lib/mia-ship-together";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

const RECENT_MS = 3 * 86_400_000;

/** Lê as partes na PrimeFlow, confirma que falta juntá-las, escreve a mensagem e põe-na na fila sem precisar do sim. */
export async function requestShipTogether(
  input: { orders: { store: string; order: string }[]; withRule: boolean; reason: string; requestedBy: string; confirm: boolean },
  gql: StoreGql,
): Promise<{ ok: boolean; message: string }> {
  const wanted = new Map<string, { store: string; number: string }>();
  for (const o of input.orders) {
    const number = /^#?(\d{3,8})$/.exec(o.order.trim())?.[1];
    if (!number) return { ok: false, message: `Número de encomenda inválido: ${o.order || "(vazio)"}. Usar, por exemplo, #1433.` };
    wanted.set(`${o.store}#${number}`, { store: o.store, number });
  }
  if (!wanted.size) return { ok: false, message: "Indique 'orders': [{ store, order }]." };
  if (wanted.size > SHIP_TOGETHER_MAX_ORDERS) return { ok: false, message: `No máximo ${SHIP_TOGETHER_MAX_ORDERS} encomendas por mensagem.` };

  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid").lean();
  if (!bridge?.miaChatJid) return { ok: false, message: "Escolha primeiro o grupo da Mia em Operação > WhatsApp." };
  const queued = await WhatsAppOutbox.find({
    workspaceId: bridge.workspaceId,
    chatJid: bridge.miaChatJid,
    status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar", "enviada"] },
  })
    .select("status text orderKeys sentAt")
    .lean();

  const orders: ShipTogetherOrder[] = [];
  const errors: string[] = [];
  for (const { store, number } of wanted.values()) {
    try {
      const { parts, complete } = await orderParts(store, number, gql);
      const plan = planShipTogether({ store, storeLabel: CS_STORE_LABEL[store as CsStoreKey] ?? store, number, complete }, parts);
      if (!plan.ok) {
        errors.push(plan.error);
        continue;
      }
      const same = queued.find((q) => (q.orderKeys ?? []).includes(plan.order.key));
      const free = queued.find(
        (q) =>
          !q.orderKeys?.length &&
          asksShipTogether(q.text, number) &&
          (q.status !== "enviada" || (q.sentAt && Date.now() - q.sentAt.getTime() < RECENT_MS)),
      );
      const dup = same ?? free;
      if (dup) errors.push(`#${number}: já há uma mensagem com este pedido (${String(dup._id)}, ${dup.status}).`);
      else orders.push(plan.order);
    } catch (e) {
      errors.push(`#${number}: ${e instanceof Error ? e.message : "erro ao ler a PrimeFlow"}`);
    }
  }
  if (errors.length) return { ok: false, message: `Nada foi pedido. ${errors.join(" ")}` };

  const msg = shipTogetherMessage(orders, input.withRule);
  if (!input.confirm) return { ok: true, message: `PRÉ-VISUALIZAÇÃO (nada pedido; repetir com confirm=true):\n${msg.text}\n\n${msg.textPt}` };
  const r = await requestOutbox({
    workspaceId: new mongoose.Types.ObjectId(String(bridge.workspaceId)),
    ...msg,
    requestedBy: input.requestedBy,
    reason: input.reason,
    kind: "envio_junto",
    verifiedOrderKeys: orders.map((o) => o.key),
  });
  if (!r.ok) return { ok: false, message: r.error };
  return { ok: true, message: JSON.stringify({ id: r.id, estado: r.status, porque: r.why, texto: msg.text }, null, 2) };
}
