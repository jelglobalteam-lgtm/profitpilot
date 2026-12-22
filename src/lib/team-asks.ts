import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import {
  ASK_MAX_AGE_MS,
  LIVE_STATUSES,
  QUIET_HEARD_MS,
  QUIET_MS,
  STATUS_AFTER,
  WAIT_PERSON_MS,
  WAIT_TALK_MS,
  WAKE_TEXT,
  WAKE_URL,
  dueAsks,
  isAddressed,
  isHeard,
  isOverdue,
  nextWakeAt,
  replyProblem,
  shouldStay,
  wakeGate,
  type AskStatus,
  type ReplyType,
} from "@/lib/team-asks-core";
import type { BridgeMessageInput } from "@/lib/whatsapp-bridge-core";
import { SENDS_PER_RUN, lisbonDay } from "@/lib/whatsapp-outbox-core";
import { loadPause } from "@/lib/automation-pause";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppAsk, type WhatsAppAskDoc } from "@/models/WhatsAppAsk";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";

/**
 * Respostas a quem escreve no grupo da equipa. A ponte lê; a app regista o pedido e avisa o Chefe (uma tarefa do Claude);
 * a resposta só sai depois de o grupo ser relido. Sem a chave da tarefa no cofre de acessos, tudo isto fica desligado.
 */

type Wid = mongoose.Types.ObjectId;
type Bridge = {
  _id: Wid;
  workspaceId: unknown;
  teamChatJid?: string | null;
  teamWakeAt?: Date | null;
  teamWakeDay?: string | null;
  teamWakes?: number | null;
  teamHeardJids?: string[] | null;
};

const toId = (v: unknown) => new mongoose.Types.ObjectId(String(v));

/** Endereço e chave da tarefa que responde no grupo, guardados pelo Emanuel no cofre de acessos. */
async function wakeCredential(wid: Wid): Promise<{ url: string; token: string } | null> {
  const row = await WorkspaceAccessCredential.findOne({ workspaceId: wid, deletedAt: null, url: { $regex: WAKE_URL } })
    .sort({ updatedAt: -1 })
    .select("url passwordEncrypted")
    .lean();
  if (!row) return null;
  try {
    const token = decrypt(row.passwordEncrypted).trim();
    return token ? { url: row.url, token } : null;
  } catch {
    return null;
  }
}

export async function repliesEnabled(b: Pick<Bridge, "workspaceId" | "teamChatJid">): Promise<boolean> {
  return Boolean(b.teamChatJid && (await wakeCredential(toId(b.workspaceId))));
}

const lastMsgId = (a: Pick<WhatsAppAskDoc, "msgIds">) => a.msgIds[a.msgIds.length - 1] ?? "";
const statusChange = (status: AskStatus, since: Date, now: Date) => ({ status, since, wakes: 0, wakeAt: nextWakeAt(status, 0, now) });

/** Passa para os pedidos o que aconteceu às respostas na fila, e fecha as perguntas de volta sem reação. */
async function settle(wid: Wid, now: Date): Promise<void> {
  await WhatsAppAsk.updateMany(
    { workspaceId: wid, status: "espera_pessoa", since: { $lt: new Date(now.getTime() - WAIT_PERSON_MS) } },
    { $set: { status: "fechado", since: now, wakeAt: null } },
  );
  const asks = await WhatsAppAsk.find({ workspaceId: wid, replyId: { $ne: null } }).select("replyId status msgIds").lean();
  if (!asks.length) return;
  const replies = await WhatsAppOutbox.find({ _id: { $in: asks.flatMap((a) => (a.replyId ? [a.replyId] : [])) } }).select("status sentAt replyType quote").lean();
  const byId = new Map(replies.map((r) => [String(r._id), r]));
  for (const a of asks) {
    const r = byId.get(String(a.replyId));
    if (r && ["aprovada", "a_enviar"].includes(r.status)) continue;
    // "Por confirmar" conta como enviada: repeti-la podia pôr a mesma resposta duas vezes no grupo.
    const sent = r && ["enviada", "por_confirmar"].includes(r.status);
    const live = LIVE_STATUSES.includes(a.status as AskStatus);
    // Se a pessoa escreveu mais depois de a resposta ter seguido, o pedido fica aberto para essa mensagem.
    const wroteMore = r?.quote?.msgId !== lastMsgId(a);
    const set = !live
      ? {}
      : sent && !wroteMore
        ? statusChange(STATUS_AFTER[(r.replyType || "resposta") as ReplyType], r.sentAt ?? now, now)
        : { wakeAt: now };
    await WhatsAppAsk.updateOne({ _id: a._id, replyId: a.replyId }, { $set: { ...set, replyId: null } });
  }
}

/** Regista os pedidos novos do grupo da equipa e fecha os que a pessoa apagou. Chamado em cada "guardar" da ponte. */
export async function noteAsks(
  b: Bridge,
  mensagens: BridgeMessageInput[],
  apagadas: { chatJid: string; msgId: string }[],
  now: Date,
): Promise<void> {
  const chatJid = b.teamChatJid;
  if (!chatJid) return;
  const mine = mensagens
    .filter((m) => m.chatJid === chatJid && !m.fromMe && m.senderJid && now.getTime() - Date.parse(m.at) < ASK_MAX_AGE_MS)
    .sort((x, y) => x.at.localeCompare(y.at));
  const gone = apagadas.filter((d) => d.chatJid === chatJid).map((d) => d.msgId);
  if ((!mine.length && !gone.length) || !(await repliesEnabled(b))) return;
  const wid = toId(b.workspaceId);
  await settle(wid, now);

  for (const m of mine) {
    // A ponte pode entregar a mesma mensagem duas vezes.
    if (await WhatsAppAsk.exists({ workspaceId: wid, chatJid, msgIds: m.msgId })) continue;
    const asks = await WhatsAppAsk.find({ workspaceId: wid, chatJid, senderJid: m.senderJid }).sort({ updatedAt: -1 }).limit(20).lean();
    const waiting = asks.find((a) => a.status === "espera_pessoa");
    const replied = asks.filter((a) => a.status !== "aberto" && a.status !== "fechado").map((a) => a.since.getTime());
    const direct = isAddressed(
      { fromMe: m.fromMe, text: m.text, toBot: m.aoChefe, at: new Date(m.at) },
      { awaitingPerson: Boolean(waiting), lastReplyAt: replied.length ? new Date(Math.max(...replied)) : null },
    );
    const always = (b.teamHeardJids ?? []).some((j) => j === m.senderJid || j === m.participante);
    if (!direct && !(always && isHeard(m))) continue;
    const same = waiting ?? asks.find((a) => a.status === "aberto");
    if (same) {
      await WhatsAppAsk.updateOne(
        { _id: same._id },
        {
          $push: { msgIds: m.msgId },
          $set: {
            status: "aberto",
            since: waiting ? now : same.since,
            wakes: 0,
            wakeAt: now,
            participant: m.participante || m.senderJid,
            ...(direct ? { direct: true, reacted: false } : {}),
          },
        },
      );
    } else {
      await WhatsAppAsk.create({
        workspaceId: wid,
        chatJid,
        senderJid: m.senderJid,
        senderName: m.senderName,
        participant: m.participante || m.senderJid,
        msgIds: [m.msgId],
        since: now,
        askedAt: new Date(m.at),
        wakeAt: now,
        direct,
      });
    }
  }

  if (gone.length) {
    const hit = { workspaceId: wid, chatJid, status: { $in: LIVE_STATUSES } };
    await WhatsAppAsk.updateMany({ ...hit, msgIds: { $in: gone } }, { $pull: { msgIds: { $in: gone } } });
    await WhatsAppAsk.updateMany({ ...hit, msgIds: { $size: 0 } }, { $set: { status: "fechado", since: now, wakeAt: null, note: "A pessoa apagou a mensagem." } });
  }
}

/** Hora de chegada da última mensagem de uma pessoa no grupo: o que o Chefe viu até ao momento em que leu. */
async function lastHumanAt(wid: Wid, chatJid: string): Promise<Date | null> {
  const m = await WhatsAppMessage.findOne({ workspaceId: wid, chatJid, fromMe: false }).sort({ receivedAt: -1 }).select("receivedAt").lean();
  return m?.receivedAt ?? null;
}

/**
 * Pedido da ponte, já com o grupo lido e entregue: leva as respostas prontas (só as escritas depois da última mensagem),
 * avisa o Chefe do que está por tratar e diz se vale a pena ficar ligada.
 */
export async function teamConversation(b: Bridge, runId: string, now: Date) {
  const idle = { esperar: false, enviar: [], reagir: [] };
  const chatJid = b.teamChatJid;
  const wid = toId(b.workspaceId);
  const cred = chatJid ? await wakeCredential(wid) : null;
  if (!chatJid || !cred || (await loadPause()).paused) return idle;
  await settle(wid, now);

  const human = await lastHumanAt(wid, chatJid);
  const ready = await WhatsAppOutbox.find({ workspaceId: wid, chatJid, kind: "resposta", status: "aprovada" }).sort({ approvedAt: 1 }).lean();
  const enviar: { id: string; chatJid: string; texto: string; citar: { msgId: string; participante: string; texto: string } | null }[] = [];
  for (const r of ready) {
    const ask = await WhatsAppAsk.exists({ _id: r.ref, status: { $in: LIVE_STATUSES } });
    const stale = human && (!r.seenAt || human > r.seenAt);
    if (!ask || stale) {
      const error = ask ? "Chegaram mensagens novas ao grupo antes do envio: não saiu." : "O pedido já estava fechado: não saiu.";
      await WhatsAppOutbox.updateOne({ _id: r._id, status: "aprovada" }, { $set: { status: "cancelada", error } });
      continue;
    }
    if (enviar.length >= SENDS_PER_RUN) continue;
    const claimed = await WhatsAppOutbox.updateOne({ _id: r._id, status: "aprovada" }, { $set: { status: "a_enviar", claimedAt: now, claimedRun: runId } });
    if (!claimed.modifiedCount) continue;
    enviar.push({
      id: String(r._id),
      chatJid,
      texto: r.text,
      citar: r.quote?.msgId ? { msgId: r.quote.msgId, participante: r.quote.participant ?? "", texto: r.quote.text ?? "" } : null,
    });
  }
  await settle(wid, now);

  const load = async () =>
    (await WhatsAppAsk.find({ workspaceId: wid, chatJid, status: { $in: LIVE_STATUSES } }).lean()).map((a) => ({
      ...a,
      status: a.status as AskStatus,
      wakeAt: a.wakeAt ?? null,
      lastWakeAt: a.lastWakeAt ?? null,
      replyPending: Boolean(a.replyId),
    }));
  let asks = await load();

  const reagir = asks
    .filter((a) => a.status === "aberto" && a.direct !== false && !a.reacted && a.msgIds.length)
    .map((a) => ({ chatJid, msgId: lastMsgId(a), participante: a.participant || a.senderJid }));
  if (reagir.length) await WhatsAppAsk.updateMany({ _id: { $in: asks.filter((a) => a.status === "aberto" && a.direct !== false).map((a) => a._id) } }, { $set: { reacted: true } });

  const today = lisbonDay(now);
  const due = dueAsks(asks, now);
  const quietMs = due.some((a) => a.status === "aberto" && a.direct === false) ? QUIET_HEARD_MS : QUIET_MS;
  const gate = wakeGate({ lastHumanAt: human, lastWakeAt: b.teamWakeAt ?? null, wakeDay: b.teamWakeDay ?? "", wakesToday: b.teamWakes ?? 0, quietMs }, now);
  if (gate === "sim" && due.length) {
    // Marca-se antes de avisar: dois pedidos da ponte ao mesmo tempo nunca avisam duas vezes.
    const mine = await WhatsAppBridge.updateOne(
      { _id: b._id, teamWakeAt: b.teamWakeAt ?? null },
      { $set: { teamWakeAt: now, teamWakeDay: today, teamWakes: b.teamWakeDay === today ? (b.teamWakes ?? 0) + 1 : 1 } },
    );
    if (mine.modifiedCount) {
      const error = await fireWake(cred);
      await WhatsAppBridge.updateOne({ _id: b._id }, { $set: { teamWakeError: error } });
      for (const a of due) {
        await WhatsAppAsk.updateOne(
          { _id: a._id },
          error
            ? { $set: { wakeAt: new Date(now.getTime() + 15 * 60_000) } }
            : { $set: { lastWakeAt: now, wakeAt: nextWakeAt(a.status, a.wakes + 1, now) }, $inc: { wakes: 1 } },
        );
      }
      asks = await load();
    }
  }

  const lastSent = await WhatsAppOutbox.findOne({
    workspaceId: wid,
    chatJid,
    kind: "resposta",
    status: "enviada",
    sentAt: { $gte: new Date(now.getTime() - WAIT_TALK_MS) },
  })
    .sort({ sentAt: -1 })
    .select("sentAt")
    .lean();
  const esperar = shouldStay({ asks, gate, replyReady: ready.length > 0, lastReplySentAt: lastSent?.sentAt ?? null }, now);
  return { esperar, enviar, reagir };
}

/** Avisa a tarefa do Claude. Devolve "" se correu bem, ou o erro (nunca a chave nem a resposta inteira). */
async function fireWake(cred: { url: string; token: string }): Promise<string> {
  try {
    const r = await fetch(cred.url, {
      method: "POST",
      headers: { Authorization: `Bearer ${cred.token}`, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({ text: WAKE_TEXT }),
      signal: AbortSignal.timeout(10_000),
      redirect: "error",
    });
    if (r.ok) return "";
    if (r.status === 401 || r.status === 403) return "A chave da tarefa que responde no grupo foi recusada: gerar outra e guardá-la no cofre de acessos.";
    if (r.status === 404) return "A tarefa que responde no grupo já não existe.";
    if (r.status === 429) return "Limite de avisos por hora atingido.";
    return `O aviso ao Chefe falhou (${r.status}).`;
  } catch {
    return "O aviso ao Chefe falhou (sem resposta).";
  }
}

export type AskView = {
  id: string;
  quem: string;
  estado: AskStatus;
  pedido_em: string;
  neste_estado_desde: string;
  atrasado: boolean;
  /** Falso: a pessoa não chamou o Chefe; ele decide se faz falta responder. */
  chamou_o_chefe: boolean;
  nota: string;
  resposta_na_fila: boolean;
  mensagens: string[];
};

/** Pedidos do grupo ainda sem fim, do mais antigo para o mais recente. */
export async function openAsks(wid: Wid, now: Date): Promise<AskView[]> {
  const asks = await WhatsAppAsk.find({ workspaceId: wid, status: { $in: LIVE_STATUSES } }).sort({ askedAt: 1 }).limit(50).lean();
  if (!asks.length) return [];
  const msgs = await WhatsAppMessage.find({ workspaceId: wid, msgId: { $in: asks.flatMap((a) => a.msgIds) } }).select("chatJid msgId text kind").lean();
  const byId = new Map(msgs.map((m) => [`${m.chatJid}|${m.msgId}`, m.text || `(${m.kind})`]));
  return asks.map((a) => ({
    id: String(a._id),
    quem: a.senderName || "(sem nome)",
    estado: a.status as AskStatus,
    pedido_em: a.askedAt.toISOString(),
    neste_estado_desde: a.since.toISOString(),
    atrasado: isOverdue({ status: a.status as AskStatus, since: a.since }, now),
    chamou_o_chefe: a.direct !== false,
    nota: a.note ?? "",
    resposta_na_fila: Boolean(a.replyId),
    mensagens: a.msgIds.map((id) => byId.get(`${a.chatJid}|${id}`) ?? "(mensagem não encontrada)"),
  }));
}

/** O que o Chefe lê antes de responder: os pedidos, a conversa recente e até onde leu. */
export async function teamPending(now = new Date()) {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default" }).lean<Bridge | null>();
  if (!b?.teamChatJid) return { ok: false as const, error: "O grupo da equipa ainda não está escolhido em Operação > WhatsApp." };
  const wid = toId(b.workspaceId);
  await settle(wid, now);
  // A hora lê-se antes da conversa: o que chegar pelo meio conta como não visto.
  const seen = (await lastHumanAt(wid, b.teamChatJid)) ?? new Date(0);
  const [pedidos, rows] = await Promise.all([
    openAsks(wid, now),
    WhatsAppMessage.find({ workspaceId: wid, chatJid: b.teamChatJid }).sort({ at: -1 }).limit(40).select("at fromMe senderName kind text fileName").lean(),
  ]);
  return {
    ok: true as const,
    respostas_ligadas: await repliesEnabled(b),
    visto_ate: seen.toISOString(),
    pedidos,
    conversa: rows.reverse().map((m) => ({
      quando: m.at.toISOString(),
      de: m.fromMe ? "JEL" : m.senderName || "(sem nome)",
      tipo: m.kind,
      texto: m.text,
      ficheiro: m.fileName || undefined,
    })),
  };
}

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** Resposta do Chefe a um pedido. Espera um pouco pelo envio, para ele saber logo se o grupo mudou entretanto. */
export async function replyToAsk(input: {
  askId: string;
  type: ReplyType | "sem_resposta";
  text: string;
  note: string;
  seenUntil: string;
  waitMs?: number;
}): Promise<{ ok: boolean; message: string; reread?: boolean }> {
  await connectToDatabase();
  const now = new Date();
  const b = await WhatsAppBridge.findOne({ key: "default" }).lean<Bridge | null>();
  if (!b?.teamChatJid || !(await repliesEnabled(b))) return { ok: false, message: "As respostas no grupo estão desligadas (falta a chave da tarefa no cofre de acessos)." };
  const wid = toId(b.workspaceId);
  await settle(wid, now);
  const ask = mongoose.isValidObjectId(input.askId) ? await WhatsAppAsk.findOne({ _id: input.askId, workspaceId: wid }).lean() : null;
  if (!ask) return { ok: false, message: "Pedido não encontrado: usar o id que whatsapp_team_pending mostra." };
  if (!LIVE_STATUSES.includes(ask.status as AskStatus)) return { ok: false, message: `Este pedido já acabou (${ask.status}).` };
  if (ask.replyId) return { ok: false, message: "Este pedido já tem uma resposta a caminho." };

  const seen = new Date(input.seenUntil);
  if (Number.isNaN(seen.getTime())) return { ok: false, message: "Falta 'visto_ate', tal como whatsapp_team_pending o devolveu." };
  const human = await lastHumanAt(wid, b.teamChatJid);
  if (human && human > seen) return { ok: false, reread: true, message: "Há mensagens novas no grupo que ainda não leu. Nada foi enviado." };

  const note = input.note.trim().slice(0, 500);
  if (input.type !== "resposta" && !note) return { ok: false, message: "Falta 'nota': o que fica por saber ou decidir, ou porque se fecha sem resposta." };
  if (input.type === "sem_resposta") {
    await WhatsAppAsk.updateOne({ _id: ask._id, replyId: null }, { $set: { status: "fechado", since: now, wakeAt: null, note } });
    return { ok: true, message: "Pedido fechado sem resposta no grupo." };
  }
  const problem = replyProblem(input.type, input.text);
  if (problem) return { ok: false, message: problem };

  const msgId = lastMsgId(ask);
  const quoted = await WhatsAppMessage.findOne({ workspaceId: wid, chatJid: ask.chatJid, msgId }).select("text").lean();
  const r = await requestOutbox({
    workspaceId: wid,
    destino: "equipa",
    text: input.text,
    requestedBy: "chefe",
    reason: `Resposta a ${ask.senderName || "um pedido"} no grupo da equipa`,
    kind: "resposta",
    ref: String(ask._id),
    reply: { type: input.type, seenAt: seen, quote: { msgId, participant: ask.participant || ask.senderJid, text: (quoted?.text ?? "").slice(0, 500) } },
  });
  if (!r.ok) return { ok: false, message: r.error };
  if (r.status !== "aprovada") {
    await WhatsAppOutbox.updateOne({ _id: r.id, status: "por_aprovar" }, { $set: { status: "cancelada", error: r.why } });
    return { ok: false, message: `Não saiu: ${r.why}. O pedido continua em aberto.` };
  }
  await WhatsAppAsk.updateOne({ _id: ask._id }, { $set: { replyId: toId(r.id), ...(note ? { note } : {}) } });

  const until = Date.now() + (input.waitMs ?? 40_000);
  while (Date.now() < until) {
    await wait(3000);
    const o = await WhatsAppOutbox.findById(r.id).select("status error").lean();
    if (o?.status === "enviada") return { ok: true, message: "Enviada." };
    if (o?.status === "cancelada") return { ok: false, reread: true, message: o.error || "Não saiu." };
    if (o?.status === "falhou") return { ok: false, message: `O envio falhou: ${o.error}. O pedido continua em aberto.` };
    if (o?.status === "por_confirmar") break;
  }
  return { ok: true, message: "Na fila: sai na próxima ligação da ponte, depois de reler o grupo. Se chegar entretanto uma mensagem nova, não sai e o pedido volta a aparecer." };
}
