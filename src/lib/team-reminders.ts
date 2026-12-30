import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { toCaseView } from "@/lib/cs-data";
import { heldByLaura } from "@/lib/cs-laura";
import { heldCases } from "@/lib/mia-review";
import { outreachSince } from "@/lib/cs-outreach";
import { listWorkspaceMembers } from "@/lib/members";
import { nextTaskNumber } from "@/lib/operation-tasks";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import {
  COLLECTION_COUNTDOWN_ENABLED,
  collectionCountdown,
  pendingCasesDigest,
  isReminderTime,
  lisbonDay,
  applyMentions,
  matchSender,
  normName,
  planReminders,
  type ReminderTask,
} from "@/lib/task-reminders-core";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { OperationTask } from "@/models/OperationTask";
import { TaskPerson } from "@/models/TaskPerson";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";
import { CsCase, type CsCaseDoc } from "@/models/CsCase";

/**
 * Tarefas pedidas no WhatsApp e lembretes da equipa no grupo "Chefe JEL" (pedidos do Emanuel, 20/12/2026 23:22 e 23:24):
 * criar tarefas a partir do grupo, cobrar o responsável com @menção (perto e depois da data limite; sem data, todos os dias)
 * e a contagem diária para a próxima coleção. Corre no início de cada leitura da ponte; os lembretes saem uma vez por dia.
 */

type Wid = mongoose.Types.ObjectId;
type Bridge = { workspaceId: unknown; teamChatJid?: string | null; taskMentions?: { key: string; jid: string }[] | null };

export const DEFAULT_APP_URL = "https://profitpilot-topaz.vercel.app";
export const taskLink = (id: string) => `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/tarefas?tarefa=${id}`;

/** Responsáveis possíveis (membros com conta e pessoas sem conta), com a chave usada nos lembretes. */
async function assignees(wid: Wid): Promise<{ key: string; name: string; userId: Wid | null; personId: Wid | null }[]> {
  const [members, people] = await Promise.all([
    listWorkspaceMembers(String(wid), "").catch(() => []),
    TaskPerson.find({ workspaceId: wid, deletedAt: null }).select("name").lean(),
  ]);
  return [
    ...members.map((m) => ({ key: `user:${m.userId}`, name: m.name, userId: new mongoose.Types.ObjectId(m.userId), personId: null })),
    ...people.map((p) => ({ key: `person:${String(p._id)}`, name: p.name, userId: null, personId: p._id })),
  ];
}

/** Participantes do grupo da equipa (sem o nosso número), pelo que a ponte já leu. */
export async function teamSenders(wid: Wid, chatJid: string): Promise<{ jid: string; name: string }[]> {
  const rows = await WhatsAppMessage.aggregate<{ _id: string; name: string }>([
    { $match: { workspaceId: wid, chatJid, fromMe: false, senderJid: { $ne: "" } } },
    { $group: { _id: "$senderJid", name: { $last: "$senderName" } } },
  ]);
  return rows.map((r) => ({ jid: r._id, name: r.name ?? "" }));
}

/** Troca os "@Nome" de um texto para o grupo da equipa pelas menções do WhatsApp. */
export async function resolveTeamMentions(wid: Wid, teamChatJid: string | null | undefined, text: string, names: string[]) {
  if (!teamChatJid) return { ok: false as const, error: "O grupo da equipa ainda não está escolhido em Operação > WhatsApp." };
  return applyMentions(text, names, await teamSenders(wid, teamChatJid));
}

/** Jid de cada responsável: primeiro o que foi ligado à mão, senão pelo nome no grupo. */
async function mentionJids(wid: Wid, b: Bridge, people: { key: string; name: string }[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  const senders = b.teamChatJid ? await teamSenders(wid, b.teamChatJid) : [];
  for (const p of people) {
    const manual = (b.taskMentions ?? []).find((m) => m.key === p.key)?.jid;
    const jid = manual || matchSender(p.name, senders);
    if (jid) out.set(p.key, jid);
  }
  return out;
}

/** Lembretes de tarefas, contagem de coleções (se estiver ligada) e casos por decidir de hoje. Uma falha aqui nunca trava a ponte. */
export async function queueTeamReminders(b: Bridge, now: Date): Promise<void> {
  if (!b.teamChatJid || !isReminderTime(now)) return;
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const today = lisbonDay(now);
  await queueTaskReminders(wid, b, now, today).catch((e) => console.error("[lembretes] tarefas:", e?.message ?? e));
  if (COLLECTION_COUNTDOWN_ENABLED) {
    await queueCollectionCountdown(wid, now, today).catch((e) => console.error("[lembretes] coleções:", e?.message ?? e));
  }
  await queuePendingCases(wid, now, today).catch((e) => console.error("[lembretes] casos:", e?.message ?? e));
}

/** Casos por decidir de dias anteriores (os de hoje nunca entram), uma vez por dia, com o link para os decidir. */
async function queuePendingCases(wid: Wid, now: Date, today: string) {
  const ref = `casos|${today}`;
  if (await WhatsAppOutbox.exists({ workspaceId: wid, kind: "casos", ref })) return;
  // Mesmo critério do aviso "casos para decidir" (cs-pending.ts).
  const rows = await CsCase.find({
    workspaceId: wid,
    deletedAt: null,
    status: { $in: ["para_aprovar", "escalar", "reembolso"] },
    decision: null,
    proposedReply: { $not: /^\s*\[Sem resposta proposta/i },
  })
    .lean<CsCaseDoc[]>();
  // As mesmas datas e a mesma separação do ecrã Casos.
  const toCheck = await heldCases(wid, rows);
  const cases = rows.filter((r) => !toCheck.has(String(r._id))).flatMap((r) => {
    const v = toCaseView(r);
    if (heldByLaura(v)) return [];
    const since = v.outreach && outreachSince(v.timeline, v.outreach);
    return [{ lastCustomerAt: new Date(v.lastCustomerAt), fromUs: !!v.outreach, outreachAt: since ? new Date(since) : null, createdAt: new Date(v.createdAt) }];
  });
  const text = pendingCasesDigest(cases, now, `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/atendimento?tab=casos`);
  if (!text) return;
  await requestOutbox({ workspaceId: wid, destino: "equipa", text, requestedBy: "lembretes", reason: "Casos por decidir de dias anteriores", kind: "casos", ref });
}

async function queueTaskReminders(wid: Wid, b: Bridge, now: Date, today: string) {
  const rows = await OperationTask.find({ workspaceId: wid, source: "whatsapp", deletedAt: null, status: { $ne: "done" } })
    .select("title status dueDate number assigneeId assigneePersonId lastReminderDay")
    .lean();
  if (!rows.length) return;
  const people = await assignees(wid);
  const nameOf = new Map(people.map((p) => [p.key, p.name]));
  const tasks: ReminderTask[] = rows.map((t) => {
    const key = t.assigneeId ? `user:${String(t.assigneeId)}` : t.assigneePersonId ? `person:${String(t.assigneePersonId)}` : "";
    return {
      id: String(t._id),
      key: t.number ? `TAR-${t.number}` : null,
      title: t.title,
      status: t.status,
      dueDate: t.dueDate ?? null,
      assigneeKey: key,
      assigneeName: nameOf.get(key) ?? "",
      lastReminderDay: t.lastReminderDay ?? "",
    };
  });
  const sentToday = await WhatsAppOutbox.countDocuments({ workspaceId: wid, kind: "lembrete", ref: { $regex: `\\|${today}$` } });
  const plan = planReminders({ tasks, now, sentToday, jids: await mentionJids(wid, b, people), link: taskLink });
  for (const m of plan) {
    // O lembrete de ontem desta pessoa, ainda por aprovar, deixa de fazer sentido: o de hoje substitui-o.
    await WhatsAppOutbox.updateMany(
      { workspaceId: wid, kind: "lembrete", status: "por_aprovar", ref: { $regex: `^${m.assigneeKey}\\|` } },
      { $set: { status: "cancelada", error: "Substituído pelo lembrete de hoje." } },
    );
    const r = await requestOutbox({
      workspaceId: wid,
      destino: "equipa",
      text: m.text,
      requestedBy: "lembretes",
      reason: `Lembrete diário de tarefas de ${m.assigneeName || "responsável"} (${m.lines.length})`,
      kind: "lembrete",
      ref: `${m.assigneeKey}|${today}`,
      mentions: m.jid ? [m.jid] : [],
    });
    if (r.ok) {
      await OperationTask.updateMany({ _id: { $in: m.lines.map((l) => l.task.id) } }, { $set: { lastReminderDay: today } });
    }
  }
}

/** Última coleção importada (Montagem) de cada loja ativa. */
async function lastCollections(wid: Wid) {
  const stores = await Store.find({ workspaceId: wid, status: "active", deletedAt: null }).select("name").lean();
  const builds = await CollectionBuild.find({ workspaceId: wid, deletedAt: null })
    .select("tag storeId importStoreIds importedAt appliedAt targets.storeId targets.appliedAt")
    .lean();
  return stores.map((s) => {
    const sid = String(s._id);
    let lastAt: Date | null = null;
    let lastTag = "";
    for (const c of builds) {
      const dates: (Date | null | undefined)[] = [];
      if (c.importedAt && (String(c.storeId) === sid || (c.importStoreIds ?? []).some((x) => String(x) === sid))) dates.push(c.importedAt);
      if (c.appliedAt && String(c.storeId) === sid) dates.push(c.appliedAt);
      for (const t of c.targets ?? []) if (t.appliedAt && String(t.storeId) === sid) dates.push(t.appliedAt);
      for (const d of dates) {
        if (d && (!lastAt || d > lastAt)) {
          lastAt = d;
          lastTag = c.tag;
        }
      }
    }
    return { name: s.name, lastAt, lastTag };
  });
}

async function queueCollectionCountdown(wid: Wid, now: Date, today: string) {
  const ref = `colecao|${today}`;
  if (await WhatsAppOutbox.exists({ workspaceId: wid, kind: "colecao", ref })) return;
  const text = collectionCountdown(await lastCollections(wid), now);
  if (!text) return;
  await WhatsAppOutbox.updateMany(
    { workspaceId: wid, kind: "colecao", status: "por_aprovar" },
    { $set: { status: "cancelada", error: "Substituída pela contagem de hoje." } },
  );
  await requestOutbox({ workspaceId: wid, destino: "equipa", text, requestedBy: "lembretes", reason: "Contagem diária para a próxima coleção", kind: "colecao", ref });
}

/**
 * Tarefa pedida num grupo do WhatsApp. O responsável é procurado pelo nome (membros e pessoas da equipa);
 * sem correspondência única, a tarefa fica sem responsável e a resposta diz quem são os possíveis.
 * Pede também a confirmação no grupo da equipa, com a @menção do responsável e a ligação para a tarefa.
 */
export async function createTaskFromWhatsApp(input: {
  title: string;
  description?: string;
  assignee?: string;
  dueDate?: string;
  priority?: string;
  store?: string;
  requestedByName?: string;
  confirmInGroup?: boolean;
}): Promise<{ ok: true; id: string; key: string; link: string; assignee: string; note: string } | { ok: false; error: string }> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default" }).lean<(Bridge & { workspaceId: Wid }) | null>();
  if (!b) return { ok: false, error: "A ponte WhatsApp ainda não foi ligada na app." };
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const title = String(input.title ?? "").trim().slice(0, 200);
  if (title.length < 3) return { ok: false, error: "Falta o título da tarefa." };

  let dueDate: Date | null = null;
  if (input.dueDate) {
    const raw = String(input.dueDate).trim();
    // Só a data (AAAA-MM-DD) conta como fim do dia em Lisboa (18:00 UTC fica dentro do mesmo dia o ano todo).
    dueDate = /^\d{4}-\d{2}-\d{2}$/.test(raw) ? new Date(`${raw}T18:00:00Z`) : new Date(raw);
    if (Number.isNaN(dueDate.getTime())) return { ok: false, error: "Data limite inválida (use AAAA-MM-DD)." };
  }

  const people = await assignees(wid);
  let assigneeKey = "";
  let note = "";
  if (input.assignee?.trim()) {
    const n = normName(input.assignee);
    const exact = people.filter((p) => normName(p.name) === n);
    const byFirst = people.filter((p) => normName(p.name).split(" ")[0] === n.split(" ")[0]);
    const pick = exact.length === 1 ? exact[0] : byFirst.length === 1 ? byFirst[0] : null;
    if (pick) assigneeKey = pick.key;
    else note = `Responsável "${input.assignee}" não encontrado com certeza. Possíveis: ${people.map((p) => p.name).join(", ") || "nenhum"}. A tarefa ficou sem responsável.`;
  }
  const who = people.find((p) => p.key === assigneeKey);

  let storeId: Wid | null = null;
  if (input.store?.trim()) {
    const stores = await Store.find({ workspaceId: wid, deletedAt: null }).select("name").lean();
    const s = stores.find((x) => normName(x.name).includes(normName(input.store as string)));
    if (s) storeId = s._id;
    else note += `${note ? " " : ""}Loja "${input.store}" não encontrada: tarefa geral.`;
  }

  const PRIORITIES = ["low", "medium", "high", "urgent"] as const;
  const priority = PRIORITIES.find((p) => p === input.priority) ?? "medium";
  const last = await OperationTask.findOne({ workspaceId: wid, status: "todo", storeId, deletedAt: null }).sort({ position: -1 }).select("position").lean();
  const number = await nextTaskNumber(wid);
  const task = await OperationTask.create({
    workspaceId: wid,
    storeId,
    title,
    description: String(input.description ?? "").slice(0, 4000),
    status: "todo",
    priority,
    number,
    position: (last?.position ?? 0) + 1,
    dueDate,
    assigneeId: who?.userId ?? null,
    assigneePersonId: who?.personId ?? null,
    source: "whatsapp",
    requestedByName: String(input.requestedByName ?? "").slice(0, 100),
  });
  const id = String(task._id);
  const key = `TAR-${number}`;
  const link = taskLink(id);

  if (input.confirmInGroup !== false && b.teamChatJid) {
    const jid = who ? (await mentionJids(wid, b, [who])).get(who.key) ?? "" : "";
    const mention = who ? (jid ? `@${jid.split("@")[0]}` : who.name) : "por definir";
    const when = dueDate
      ? new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" }).format(dueDate)
      : "sem data (lembro todos os dias até ter uma)";
    const text = `Tarefa criada: ${key} ${title}\nResponsável: ${mention}\nData limite: ${when}\n${link}`;
    const r = await requestOutbox({
      workspaceId: wid,
      destino: "equipa",
      text,
      requestedBy: "tarefas",
      reason: `Confirmação da tarefa ${key} pedida no WhatsApp`,
      kind: "tarefa",
      ref: `tarefa|${id}`,
      mentions: jid ? [jid] : [],
    });
    if (!r.ok) note += `${note ? " " : ""}Confirmação no grupo não pedida: ${r.error}`;
    else if (r.status === "por_aprovar") note += `${note ? " " : ""}Confirmação no grupo à espera (travão diário do grupo atingido).`;
  }
  return { ok: true, id, key, link, assignee: who?.name ?? "", note };
}

/** Liga um responsável a um participante do grupo da equipa (para a @menção), quando o nome não chega. */
export async function setTaskMention(assigneeName: string, senderName: string): Promise<{ ok: boolean; message: string }> {
  await connectToDatabase();
  const b = await WhatsAppBridge.findOne({ key: "default" }).lean<(Bridge & { _id: Wid }) | null>();
  if (!b?.teamChatJid) return { ok: false, message: "O grupo da equipa ainda não está escolhido em Operação > WhatsApp." };
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const [people, senders] = await Promise.all([assignees(wid), teamSenders(wid, b.teamChatJid)]);
  const p = people.find((x) => normName(x.name) === normName(assigneeName));
  const s = senders.filter((x) => normName(x.name) === normName(senderName));
  if (!p || s.length !== 1) {
    return {
      ok: false,
      message: `Sem correspondência única. Responsáveis: ${people.map((x) => x.name).join(", ") || "nenhum"}. Participantes do grupo: ${senders.map((x) => x.name || "(sem nome)").join(", ") || "nenhum (ainda ninguém escreveu)"}.`,
    };
  }
  await WhatsAppBridge.updateOne({ _id: b._id }, { $pull: { taskMentions: { key: p.key } } });
  await WhatsAppBridge.updateOne({ _id: b._id }, { $push: { taskMentions: { key: p.key, jid: s[0].jid } } });
  return { ok: true, message: `${p.name} ligado a ${s[0].name} no grupo da equipa.` };
}
