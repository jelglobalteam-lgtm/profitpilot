import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { loadAsked } from "@/lib/mia-asked";
import { GROUP_REPEAT_MS, askedNotToShip, dailyListMessage, listDay, listRef, listedToday, planDailyList, type DailyOrder } from "@/lib/mia-daily-list";
import { openOrderParts } from "@/lib/primeflow";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Lê na PrimeFlow tudo o que a loja tem pago e sem rastreio, escreve a lista do dia e põe-na na fila. */
export async function requestDailyList(input: {
  store: string;
  /** Encomendas a deixar de fora desta vez. */
  leaveOut: string[];
  reason: string;
  requestedBy: string;
  confirm: boolean;
}): Promise<{ ok: boolean; message: string }> {
  const no = (message: string) => ({ ok: false, message });
  const shop = SHOP_BY_STORE[input.store];
  if (!shop) return no("Loja inválida.");
  // As duas RivaSylt são a mesma loja na PrimeFlow: uma só lista, para não ir a mesma duas vezes.
  const store = Object.keys(SHOP_BY_STORE).find((s) => SHOP_BY_STORE[s] === shop) ?? input.store;
  const label = CS_STORE_LABEL[store as CsStoreKey] ?? store;
  const leaveOut = new Set<string>();
  for (const o of input.leaveOut) {
    const n = /^#?(\d{3,8})$/.exec(o.trim())?.[1];
    if (!n) return no(`Número de encomenda inválido em 'leave_out': ${o || "(vazio)"}. Usar, por exemplo, #1001.`);
    leaveOut.add(n);
  }

  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid").lean();
  if (!bridge?.miaChatJid) return no("Escolha primeiro o grupo da Mia em Operação > WhatsApp.");
  const wid = new mongoose.Types.ObjectId(String(bridge.workspaceId));
  const chat = { workspaceId: wid, chatJid: bridge.miaChatJid };
  const now = new Date();
  const day = listDay(now);
  const ref = listRef(day, store);
  // Uma lista de outro dia ainda por sair também conta: aprovadas as duas, a mesma lista seguia duas vezes.
  const other = await WhatsAppOutbox.findOne({
    ...chat,
    kind: "lista_diaria",
    $or: [
      { ref, status: { $nin: ["cancelada", "falhou"] } },
      { ref: { $regex: ` ${store}$` }, status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar"] } },
    ],
  })
    .select("status ref")
    .lean();
  if (other) {
    const what = `Já há uma lista de ${label} de ${other.ref.slice(0, 10)} (${String(other._id)}, ${other.status}).`;
    return no(other.status === "por_aprovar" ? `${what} Para a refazer, retirar primeiro essa com whatsapp_outbox_withdraw.` : what);
  }

  const [free, asked] = await Promise.all([
    WhatsAppOutbox.find({ ...chat, kind: { $nin: ["envio_junto", "lista_diaria"] }, status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar"] } }).select("text").lean(),
    loadAsked(wid, now),
  ]);
  const said = [...asked.group.filter((g) => now.getTime() - g.at.getTime() < GROUP_REPEAT_MS).map((g) => g.text), ...free.map((q) => q.text)];

  let plan: ReturnType<typeof planDailyList>;
  try {
    plan = planDailyList(store, await openOrderParts(shop));
  } catch (e) {
    // Ela só trata o que está na lista: uma leitura a meio não pode dar uma lista incompleta.
    return no(`Nada foi pedido: ${e instanceof Error ? e.message : "erro ao ler a PrimeFlow"}`);
  }
  const orders: DailyOrder[] = [];
  const out = [...plan.out];
  for (const o of plan.orders) {
    if (leaveOut.has(o.number)) out.push(`#${o.number}: deixada de fora por quem pediu a lista.`);
    else if (said.some((t) => askedNotToShip(t, o.number))) out.push(`#${o.number}: pediu-se à Mia para não a enviar.`);
    else orders.push(o);
  }
  const left = out.length ? `\nFicam de fora:\n${out.join("\n")}` : "";
  const pieces = orders.flatMap((o) => o.pieces);
  if (!pieces.length) return no(`Nada foi pedido: não há peças pagas por enviar em ${label}.${left}`);

  // Uma lista em texto livre ainda na fila conta como já enviada.
  const repeated = new Set(listedToday([...asked.group, ...free.map((q) => ({ at: now, text: q.text }))], pieces, now));
  if (repeated.size) {
    const missing = pieces.filter((p) => !repeated.has(p));
    return no(
      `Nada foi pedido: hoje já seguiu no grupo, ou está na fila, uma lista com ${repeated.size} destas ${pieces.length} peças.` +
        (missing.length ? ` Faltam nela ${missing.join(", ")}: pedir só essas com whatsapp_send_request.` : "") +
        left,
    );
  }

  const msg = dailyListMessage(store, label, pieces);
  const total = `${pieces.length} peça(s) de ${orders.length} encomenda(s)`;
  if (!input.confirm) return { ok: true, message: `PRÉ-VISUALIZAÇÃO (nada pedido; repetir com confirm=true). ${total}:\n${msg.text}\n\n${msg.textPt}${left}` };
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
  return { ok: true, message: JSON.stringify({ id: r.id, estado: r.status, porque: r.why, total, texto: msg.text, de_fora: out }, null, 2) };
}
