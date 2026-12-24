import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import type { StoreGql } from "@/lib/mail/case-send";
import { loadAsked } from "@/lib/mia-asked";
import { DAILY_LIST_MAX_ORDERS, GROUP_REPEAT_MS, alreadyAsked, askedNotToShip, dailyListMessage, listDay, listRef, planDailyOrder, type DailyOrder } from "@/lib/mia-daily-list";
import { orderParts } from "@/lib/primeflow";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Confirma cada encomenda na PrimeFlow, escreve a lista do dia com as que cumprem e põe-na na fila sem precisar do sim. */
export async function requestDailyList(
  input: { store: string; orders: string[]; reason: string; requestedBy: string; confirm: boolean },
  gql: StoreGql,
): Promise<{ ok: boolean; message: string }> {
  const no = (message: string) => ({ ok: false, message });
  const label = CS_STORE_LABEL[input.store as CsStoreKey];
  if (!label) return no("Loja inválida.");
  const numbers = new Set<string>();
  for (const o of input.orders) {
    const n = /^#?(\d{3,8})$/.exec(o.trim())?.[1];
    if (!n) return no(`Número de encomenda inválido: ${o || "(vazio)"}. Usar, por exemplo, #1001.`);
    numbers.add(n);
  }
  if (!numbers.size) return no("Indique 'orders': os números das encomendas.");
  if (numbers.size > DAILY_LIST_MAX_ORDERS) return no(`No máximo ${DAILY_LIST_MAX_ORDERS} encomendas por lista.`);

  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid").lean();
  if (!bridge?.miaChatJid) return no("Escolha primeiro o grupo da Mia em Operação > WhatsApp.");
  const wid = new mongoose.Types.ObjectId(String(bridge.workspaceId));
  const chat = { workspaceId: wid, chatJid: bridge.miaChatJid };
  const now = new Date();
  const day = listDay(now);
  const ref = listRef(day, input.store);
  const today = await WhatsAppOutbox.findOne({ ...chat, kind: "lista_diaria", ref, status: { $nin: ["cancelada", "falhou"] } }).select("status").lean();
  if (today) return no(`Já há uma lista de ${label} para ${day} (${String(today._id)}, ${today.status}). O que faltar pede-se com whatsapp_mia_ship_together.`);

  const [queued, asked] = await Promise.all([
    WhatsAppOutbox.find({ ...chat, status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar", "enviada"] } }).select("status text orderKeys sentAt waMsgId").lean(),
    loadAsked(wid, now),
  ]);
  const recent = (d: Date | null | undefined) => Boolean(d && now.getTime() - d.getTime() < GROUP_REPEAT_MS);
  // As que o servidor escreveu comparam-se pela chave, que distingue as partes; aqui só conta o que se escreveu à mão ou em texto livre.
  const written = new Set(queued.filter((q) => q.orderKeys?.length && q.waMsgId).map((q) => q.waMsgId));
  const said = [
    ...asked.group.filter((g) => recent(g.at) && !written.has(g.msgId)).map((g) => g.text),
    ...queued.filter((q) => !q.orderKeys?.length && (q.status !== "enviada" || recent(q.sentAt))).map((q) => q.text),
  ];

  const orders: DailyOrder[] = [];
  const out: string[] = [];
  for (const number of numbers) {
    let plan: ReturnType<typeof planDailyOrder>;
    try {
      const { parts, complete } = await orderParts(input.store, number, gql);
      plan = planDailyOrder({ store: input.store, number, complete }, parts);
    } catch (e) {
      // Só há uma lista por dia: uma falha de leitura não pode deixar uma encomenda boa de fora.
      return no(`Nada foi pedido. #${number}: ${e instanceof Error ? e.message : "erro ao ler a PrimeFlow"}. Repetir, ou tirar esta encomenda da lista.`);
    }
    if (!plan.ok) out.push(`#${number}: ${plan.why}.`);
    else {
      const { key } = plan.order;
      if (said.some((t) => askedNotToShip(t, number))) out.push(`#${number}: pediu-se à Mia para não a enviar.`);
      else if (queued.some((q) => (q.orderKeys ?? []).includes(key)) || said.some((t) => alreadyAsked(t, number, true))) out.push(`#${number}: já foi pedida à Mia.`);
      else orders.push(plan.order);
    }
  }
  const left = out.length ? `\nFicam de fora:\n${out.join("\n")}` : "";
  if (!orders.length) return no(`Nada foi pedido: nenhuma encomenda cumpre.${left}`);

  const msg = dailyListMessage(day, label, orders.map((o) => o.number));
  if (!input.confirm) return { ok: true, message: `PRÉ-VISUALIZAÇÃO (nada pedido; repetir com confirm=true):\n${msg.text}\n\n${msg.textPt}${left}` };
  const r = await requestOutbox({
    workspaceId: wid,
    ...msg,
    requestedBy: input.requestedBy,
    reason: input.reason,
    kind: "lista_diaria",
    ref,
    verifiedOrderKeys: orders.map((o) => o.key),
  });
  if (!r.ok) return no(r.error);
  return { ok: true, message: JSON.stringify({ id: r.id, estado: r.status, porque: r.why, texto: msg.text, de_fora: out }, null, 2) };
}
