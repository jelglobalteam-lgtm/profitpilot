/**
 * Lembretes de tarefas no grupo da equipa (WhatsApp "Chefe JEL"), sem base de dados, para se poderem testar.
 *
 * Pedido do Emanuel (20/12/2026 23:22): quem escreve no grupo pode pedir tarefas; o Chefe cobra o responsável
 * com uma @menção perto da data limite e depois dela, e as tarefas sem data são lembradas uma vez por dia,
 * a perguntar se querem pôr data ou ajustar. Para não fazer spam: só tarefas criadas pelo WhatsApp, uma vez por dia
 * (a partir das 09:00 de Lisboa), uma mensagem por pessoa com todas as tarefas dela, e um limite de mensagens por dia.
 */

import { ageLabel } from "@/lib/cs-types";

/** Hora de Lisboa a partir da qual saem os lembretes do dia. */
export const REMINDER_HOUR = 9;
/** Mensagens de lembrete por dia, no total (uma por pessoa). */
export const REMINDER_MESSAGES_PER_DAY = 6;
/** Tarefas listadas numa mensagem; as restantes ficam como "e mais N". */
export const REMINDER_TASKS_PER_MESSAGE = 5;
/** Dias antes da data limite em que já se lembra. */
export const REMINDER_DAYS_BEFORE = 1;

export type ReminderTask = {
  id: string;
  key: string | null;
  title: string;
  status: string;
  dueDate: Date | null;
  /** "user:<id>" ou "person:<id>"; vazio = sem responsável. */
  assigneeKey: string;
  assigneeName: string;
  /** Dia de Lisboa (AAAA-MM-DD) do último lembrete. */
  lastReminderDay: string;
};

export type ReminderKind = "hoje" | "amanha" | "atraso" | "sem_data";

export type ReminderLine = { task: ReminderTask; kind: ReminderKind; daysLate: number };

export type ReminderMessage = {
  assigneeKey: string;
  assigneeName: string;
  /** Jid do WhatsApp para a menção (vazio = sem menção, só o nome). */
  jid: string;
  lines: ReminderLine[];
  text: string;
};

const DAY = 86_400_000;

/** Dia de Lisboa (AAAA-MM-DD). */
export function lisbonDay(d: Date): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Europe/Lisbon", year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
}

export function lisbonHour(d: Date): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Europe/Lisbon", hour: "2-digit", hourCycle: "h23" }).format(d));
}

const dayNumber = (day: string) => Math.round(Date.parse(`${day}T00:00:00Z`) / DAY);

/** O que dizer de uma tarefa hoje, ou null se ainda não é altura. */
export function reminderKind(task: ReminderTask, now: Date): { kind: ReminderKind; daysLate: number } | null {
  if (task.status === "done") return null;
  if (!task.dueDate) return { kind: "sem_data", daysLate: 0 };
  const diff = dayNumber(lisbonDay(task.dueDate)) - dayNumber(lisbonDay(now));
  if (diff < 0) return { kind: "atraso", daysLate: -diff };
  if (diff === 0) return { kind: "hoje", daysLate: 0 };
  if (diff <= REMINDER_DAYS_BEFORE) return { kind: "amanha", daysLate: 0 };
  return null;
}

/** Os lembretes só saem uma vez por dia, a partir das 09:00 de Lisboa. */
export function isReminderTime(now: Date): boolean {
  return lisbonHour(now) >= REMINDER_HOUR;
}

const fmtDate = (d: Date) =>
  new Intl.DateTimeFormat("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit" }).format(d);

function lineText(l: ReminderLine, link: (id: string) => string): string {
  const name = `${l.task.key ? `${l.task.key} ` : ""}${l.task.title}`;
  const when =
    l.kind === "hoje"
      ? "termina hoje"
      : l.kind === "amanha"
        ? `termina amanhã (${fmtDate(l.task.dueDate as Date)})`
        : l.kind === "atraso"
          ? `em atraso há ${l.daysLate} ${l.daysLate === 1 ? "dia" : "dias"} (data limite ${fmtDate(l.task.dueDate as Date)})`
          : "ainda não tem data. Quer marcar uma ou mudar a tarefa?";
  return `• ${name}: ${when}\n${link(l.task.id)}`;
}

/** Texto da mensagem para uma pessoa. A menção é "@<número>", como o WhatsApp a espera. */
export function reminderText(name: string, jid: string, lines: ReminderLine[], link: (id: string) => string): string {
  const who = jid ? `@${jid.split("@")[0]}` : name;
  const shown = lines.slice(0, REMINDER_TASKS_PER_MESSAGE);
  const more = lines.length - shown.length;
  const head = lines.length === 1 ? `${who}, tem esta tarefa por fazer:` : `${who}, tem estas tarefas por fazer:`;
  const body = shown.map((l) => lineText(l, link)).join("\n\n");
  const tail = more > 0 ? `\n\nE mais ${more} na app.` : "";
  const close =
    lines.length === 1
      ? "Quando acabar, marque-a como concluída na app ou avise aqui. Se precisar de outra data, diga."
      : "À medida que as acabar, marque-as como concluídas na app ou avise aqui. Se precisar de outra data, diga.";
  return `${head}\n\n${body}${tail}\n\n${close}`;
}

/**
 * Lembretes de hoje: tarefas por fazer, com responsável, ainda não lembradas hoje, agrupadas por pessoa,
 * ordem: atraso, hoje, amanhã, sem data. Até REMINDER_MESSAGES_PER_DAY mensagens, menos as já enviadas hoje.
 */
/**
 * Lembretes de hoje: tarefas por fazer, com responsável, ainda não lembradas hoje, agrupadas por pessoa,
 * ordem: atraso, hoje, amanhã, sem data. Até REMINDER_MESSAGES_PER_DAY mensagens, menos as já enviadas hoje.
 */
export function planReminders(input: {
  tasks: ReminderTask[];
  now: Date;
  /** Mensagens de lembrete já pedidas hoje. */
  sentToday: number;
  /** assigneeKey -> jid do WhatsApp. */
  jids: Map<string, string>;
  link: (id: string) => string;
}): ReminderMessage[] {
  if (!isReminderTime(input.now)) return [];
  const today = lisbonDay(input.now);
  const order: Record<ReminderKind, number> = { atraso: 0, hoje: 1, amanha: 2, sem_data: 3 };
  const byPerson = new Map<string, { name: string; lines: ReminderLine[] }>();
  for (const t of input.tasks) {
    if (!t.assigneeKey || t.lastReminderDay === today) continue;
    const k = reminderKind(t, input.now);
    if (!k) continue;
    const g = byPerson.get(t.assigneeKey) ?? { name: t.assigneeName, lines: [] };
    g.lines.push({ task: t, ...k });
    byPerson.set(t.assigneeKey, g);
  }
  const room = Math.max(REMINDER_MESSAGES_PER_DAY - input.sentToday, 0);
  return [...byPerson.entries()]
    .map(([key, g]) => {
      const lines = g.lines.sort((a, b) => order[a.kind] - order[b.kind] || b.daysLate - a.daysLate);
      const jid = input.jids.get(key) ?? "";
      return { assigneeKey: key, assigneeName: g.name, jid, lines, text: reminderText(g.name, jid, lines, input.link) };
    })
    .sort((a, b) => order[a.lines[0].kind] - order[b.lines[0].kind] || b.lines.length - a.lines.length)
    .slice(0, room);
}

/** Normaliza um nome para comparar (sem acentos, minúsculas, um espaço). */
export function normName(s: string): string {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Liga o responsável de uma tarefa a um participante do grupo pelo nome: nome igual, ou primeiro nome igual
 * quando só um participante o tem. Na dúvida, não liga (o lembrete sai com o nome, sem menção).
 */
export function matchSender(name: string, senders: { jid: string; name: string }[]): string {
  const n = normName(name);
  if (!n) return "";
  const exact = senders.filter((s) => normName(s.name) === n);
  if (exact.length === 1) return exact[0].jid;
  const first = n.split(" ")[0];
  const byFirst = senders.filter((s) => normName(s.name).split(" ")[0] === first);
  return byFirst.length === 1 ? byFirst[0].jid : "";
}

/** Número máximo de pessoas identificadas numa mensagem para o grupo da equipa. */
export const MAX_TEAM_MENTIONS = 5;

/**
 * Identifica pessoas num texto para o grupo da equipa: troca cada "@Nome" pelo número, que é o que o WhatsApp transforma
 * em menção, e devolve os participantes a avisar. Falha em vez de adivinhar: um "@Nome" sem correspondência não avisa ninguém.
 */
export function applyMentions(
  text: string,
  names: string[],
  senders: { jid: string; name: string }[],
  missing = (name: string) => `Não encontrei uma só pessoa chamada "${name}" entre quem já escreveu no grupo da equipa.`,
): { ok: true; text: string; jids: string[] } | { ok: false; error: string } {
  const wanted = [...new Set(names.map((n) => n.trim().replace(/^@/, "").trim()).filter(Boolean))];
  if (wanted.length > MAX_TEAM_MENTIONS) return { ok: false, error: `No máximo ${MAX_TEAM_MENTIONS} pessoas identificadas por mensagem.` };
  let out = text;
  const jids: string[] = [];
  // Os nomes mais compridos primeiro, para "@Ana Silva" não ser apanhado por "@Ana".
  for (const name of wanted.sort((a, b) => b.length - a.length)) {
    const jid = matchSender(name, senders);
    if (!jid) return { ok: false, error: missing(name) };
    const escaped = name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const at = new RegExp(`@${escaped}(?![\\p{L}\\p{N}])`, "gu");
    const next = out.replace(at, () => `@${jid.split("@")[0]}`);
    if (next === out) return { ok: false, error: `O texto não tem "@${name}": escreva-o onde a pessoa deve ser identificada.` };
    out = next;
    if (!jids.includes(jid)) jids.push(jid);
  }
  return { ok: true, text: out, jids };
}

/** Uma coleção nova por loja de 7 em 7 dias (Emanuel, 20/12/2026 23:24). */
export const COLLECTION_CYCLE_DAYS = 7;
/**
 * Contagem no grupo da equipa suspensa "para já" (Emanuel, 25/12/2026 10:56). Para a retomar, mudar para true
 * e repor "a próxima coleção" no texto da rotina equipa_lembretes (automations-core.ts).
 */
export const COLLECTION_COUNTDOWN_ENABLED: boolean = false;
/** A contagem no grupo começa 4 dias antes. */
export const COLLECTION_COUNTDOWN_FROM = 4;

export type StoreCollectionInfo = { name: string; lastAt: Date | null; lastTag: string };

/**
 * Contagem diária para a próxima coleção, por loja ativa, a contar da última coleção importada.
 * Faltam 4, 3, 2, 1 dias; no dia, "hoje"; depois, "atrasada há N dias" até ser importada.
 * Devolve null quando nenhuma loja está na janela.
 */
export function collectionCountdown(stores: StoreCollectionInfo[], now: Date): string | null {
  const today = dayNumber(lisbonDay(now));
  const lines: { left: number; text: string }[] = [];
  for (const s of stores) {
    // Loja sem coleção importada na app: não há de onde contar (fica fora, para não lembrar todos os dias sem sentido).
    if (!s.lastAt) continue;
    const left = dayNumber(lisbonDay(s.lastAt)) + COLLECTION_CYCLE_DAYS - today;
    if (left > COLLECTION_COUNTDOWN_FROM) continue;
    const last = `última: ${s.lastTag ? `${s.lastTag}, ` : ""}${fmtDate(s.lastAt)}`;
    const text =
      left > 1
        ? `faltam ${left} dias para a nova coleção`
        : left === 1
          ? "falta 1 dia para a nova coleção (amanhã)"
          : left === 0
            ? "hoje é dia de pôr a nova coleção"
            : `a nova coleção está atrasada há ${-left} ${-left === 1 ? "dia" : "dias"}`;
    lines.push({ left, text: `• ${s.name}: ${text} (${last}).` });
  }
  if (!lines.length) return null;
  lines.sort((a, b) => a.left - b.left);
  return `Cada loja leva uma coleção nova de 7 em 7 dias:\n\n${lines.map((l) => l.text).join("\n")}\n\nA contagem recomeça quando a coleção for importada na app.`;
}

/** Caso por decidir: quando o cliente escreveu pela última vez e, se somos nós a escrever sem email novo dele, desde quando. */
export type PendingCaseInfo = { lastCustomerAt: Date; outreachAt: Date | null; fromUs: boolean; createdAt: Date };

/**
 * Lembrete dos casos por decidir, agrupado como no ecrã Casos (Emanuel, 27/12/2026): os clientes à espera contam-se
 * pelo dia do último email deles, dos mais antigos para os mais recentes, e os casos em que somos nós a escrever vão à parte.
 * Só entra o que é de dias anteriores (Emanuel, 21/12/2026 00:13). Nada antigo = null (não sai mensagem).
 */
export function pendingCasesDigest(cases: PendingCaseInfo[], now: Date, link: string): string | null {
  const today = dayNumber(lisbonDay(now));
  const byAge = new Map<number, number>();
  let waiting = 0;
  let fromUs = 0;
  for (const c of cases) {
    const age = today - dayNumber(lisbonDay(c.fromUs ? (c.outreachAt ?? c.createdAt) : c.lastCustomerAt));
    if (age < 1) continue;
    if (c.fromUs) {
      fromUs++;
      continue;
    }
    waiting++;
    byAge.set(age, (byAge.get(age) ?? 0) + 1);
  }
  const total = waiting + fromUs;
  if (!total) return null;
  const blocks = [`${total === 1 ? "Há 1 caso" : `Há ${total} casos`} por decidir no Atendimento, de dias anteriores.`];
  if (waiting) {
    const lines = [...byAge.entries()].sort((a, b) => b[0] - a[0]).map(([age, n]) => `• ${n} ${ageLabel(age)}`);
    blocks.push(`Cliente à espera (${waiting}), pelo último email dele:\n${lines.join("\n")}`);
  }
  if (fromUs) blocks.push(`Escrevemos nós, sem email novo do cliente: ${fromUs}`);
  blocks.push(`Ver e decidir: ${link}`);
  return blocks.join("\n\n");
}
