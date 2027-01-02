import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { CS_STORE_LABEL, type CsStoreKey } from "@/lib/cs-types";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { loadAsked, loadItemChoices } from "@/lib/mia-asked";
import { GROUP_REPEAT_MS, dailyListMessage, keepOut, listDay, listRef, listedToday, nightlyAlert, nightlyStarted, pastCutoff, planDailyList, NIGHTLY_TRIES, NIGHTLY_WAIT_MS, type DailyOrder, type ListState } from "@/lib/mia-daily-list";
import { openOrderParts } from "@/lib/primeflow";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { isDailyListAuto } from "@/lib/whatsapp-outbox-core";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

export type ListResult = { ok: boolean; message: string; state: ListState; missing?: string[]; out?: string[]; /** As de fora que dependem de uma escolha nossa. */ waiting?: string[] };

/** Lê na PrimeFlow tudo o que a loja tem pago e sem rastreio, escreve a lista do dia e põe-na na fila. */
export async function requestDailyList(input: {
  store: string;
  /** Encomendas a deixar de fora desta vez. */
  leaveOut: string[];
  reason: string;
  requestedBy: string;
  confirm: boolean;
  /** Depois desta hora (ms) já não entra nada na fila: quem pediu desistiu e avisou. */
  giveUpAt?: number;
}): Promise<ListResult> {
  const no = (message: string, state: ListState = "recusada", missing?: string[], waiting?: string[]) => ({ ok: false, message, state, missing, waiting });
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
  if (isDailyListAuto(store) && pastCutoff(now)) return no(`Já passou a hora limite de hoje da Mia. A lista de ${label} de ${day} sai sozinha durante a noite, com o que estiver pago até lá.`);
  const other = await WhatsAppOutbox.findOne({ ...chat, kind: "lista_diaria", ref, status: { $nin: ["cancelada", "falhou"] } }).select("status").lean();
  if (other) {
    const what = `Já há uma lista de ${label} de ${day} (${String(other._id)}, ${other.status}).`;
    return no(other.status === "por_aprovar" ? `${what} Para a refazer, retirar primeiro essa com whatsapp_outbox_withdraw.` : what, "ja_havia");
  }

  const [free, asked, choices] = await Promise.all([
    WhatsAppOutbox.find({ ...chat, kind: { $nin: ["envio_junto", "lista_diaria"] }, status: { $in: ["por_aprovar", "aprovada", "a_enviar", "por_confirmar"] } }).select("text createdAt").lean(),
    loadAsked(wid, now),
    loadItemChoices(wid, now),
  ]);
  const said = [...asked.group.filter((g) => now.getTime() - g.at.getTime() < GROUP_REPEAT_MS), ...free.map((q) => ({ at: q.createdAt, text: q.text }))];

  let plan: ReturnType<typeof planDailyList>;
  try {
    plan = planDailyList(store, await openOrderParts(shop));
  } catch (e) {
    // Ela só trata o que está na lista: uma leitura a meio não pode dar uma lista incompleta.
    return no(`Nada foi pedido: ${e instanceof Error ? e.message : "erro ao ler a PrimeFlow"}`, "leitura");
  }
  const orders: DailyOrder[] = [];
  const out = [...plan.out];
  const waiting: string[] = [];
  for (const o of plan.orders) {
    const kept = keepOut(o.number, said, choices);
    if (leaveOut.has(o.number)) out.push(`#${o.number}: deixada de fora por quem pediu a lista.`);
    else if (kept) {
      out.push(kept.why);
      if (kept.waiting) waiting.push(kept.why);
    } else orders.push(o);
  }
  const left = out.length ? `\nFicam de fora:\n${out.join("\n")}` : "";
  const pieces = orders.flatMap((o) => o.pieces);
  if (!pieces.length) return { ...no(`Nada foi pedido: não há peças pagas por enviar em ${label}.${left}`, "vazia"), out, waiting };

  // Uma lista em texto livre ainda na fila conta como já enviada.
  const repeated = new Set(listedToday([...asked.group, ...free.map((q) => ({ at: now, text: q.text }))], pieces, now));
  if (repeated.size) {
    const missing = pieces.filter((p) => !repeated.has(p));
    return no(
      `Nada foi pedido: hoje já seguiu no grupo, ou está na fila, uma lista com ${repeated.size} destas ${pieces.length} peças.` +
        (missing.length ? ` Faltam nela ${missing.join(", ")}: pedir só essas com whatsapp_send_request.` : "") +
        left,
      "repetida",
      missing,
      waiting,
    );
  }

  const msg = dailyListMessage(store, label, pieces);
  const total = `${pieces.length} peça(s) de ${orders.length} encomenda(s)`;
  if (!input.confirm) return { ok: true, state: "vazia", message: `PRÉ-VISUALIZAÇÃO (nada pedido; repetir com confirm=true). ${total}:\n${msg.text}\n\n${msg.textPt}${left}` };
  if (input.giveUpAt && Date.now() >= input.giveUpAt) return no("Nada foi pedido: a PrimeFlow demorou demasiado.", "leitura");
  // A lista é completa: uma de outro dia que ficou por sair já está nesta, e as duas não podem seguir.
  await WhatsAppOutbox.updateMany(
    { ...chat, kind: "lista_diaria", ref: { $regex: ` ${store}$`, $ne: ref }, status: { $in: ["por_aprovar", "aprovada"] } },
    { $set: { status: "cancelada", error: `Substituída pela lista de ${day}.` } },
  );
  const r = await requestOutbox({
    workspaceId: wid,
    ...msg,
    requestedBy: input.requestedBy,
    reason: [input.reason, out.length ? `Ficaram de fora: ${out.join(" ")}` : ""].filter(Boolean).join(" "),
    kind: "lista_diaria",
    ref,
    verifiedOrderKeys: orders.map((o) => o.key),
  });
  if (!r.ok) return no(r.error);
  return { ok: true, waiting, state: r.status === "aprovada" ? "pedida" : "por_aprovar", message: JSON.stringify({ id: r.id, estado: r.status, porque: r.why, total, texto: msg.text, de_fora: out }, null, 2) };
}

/**
 * A lista da RivaSylt, todas as noites sem ninguém a pedir (Emanuel, 24/12/2026 01:56). Corre às 03:00 UTC: 11:00 na China, que
 * não muda a hora, meia hora antes do limite da Mia. Se não sair, avisa o grupo da equipa; nunca segue uma lista incompleta.
 */
export async function sendNightlyList(now = new Date()): Promise<{ queued: number }> {
  if (!nightlyStarted(now) || pastCutoff(now)) return { queued: 0 };
  let r: ListResult = { ok: false, state: "leitura", message: "" };
  const start = Date.now();
  const giveUpAt = start + 230_000;
  // A execução acaba aos 300 s: uma leitura presa conta como falhada a tempo de avisar.
  const tooLate = new Promise<ListResult>((done) => setTimeout(() => done({ ok: false, state: "leitura", message: "a PrimeFlow demorou demasiado" }), 240_000).unref());
  for (let i = 0; i < NIGHTLY_TRIES && r.state === "leitura"; i++) {
    if (i && Date.now() - start > 120_000) break;
    if (i) await new Promise((done) => setTimeout(done, NIGHTLY_WAIT_MS));
    try {
      const ask = requestDailyList({ store: "rivasylt-it", leaveOut: [], reason: "Lista diária, pedida pela app às 03:00 UTC.", requestedBy: "app", confirm: true, giveUpAt });
      r = await Promise.race([ask, tooLate]);
    } catch (e) {
      // Ao repetir, uma lista que tenha chegado a entrar na fila é reconhecida e não se duplica.
      r = { ok: false, state: "leitura", message: e instanceof Error ? e.message : "erro" };
    }
  }
  const alert = nightlyAlert(r, now);
  if (alert) {
    const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
    if (bridge) await requestOutbox({ workspaceId: new mongoose.Types.ObjectId(String(bridge.workspaceId)), destino: "equipa", text: alert, requestedBy: "app", reason: "A lista diária da Mia precisa de atenção" });
  }
  // O erro fica no registo da página Automações.
  if (["leitura", "recusada", "por_aprovar"].includes(r.state)) throw new Error(`Lista diária: ${r.message.slice(0, 250)}`);
  return { queued: r.state === "pedida" ? 1 : 0 };
}
