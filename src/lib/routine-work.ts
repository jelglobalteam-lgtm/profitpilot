import "server-only";
import mongoose from "mongoose";
import { previousRun, routineOf, type Schedule } from "@/lib/automations-core";
import { resolveMailbox } from "@/lib/mailbox";
import { sendWork } from "@/lib/mail/case-send";
import { senderOf, storesOfMailbox } from "@/lib/mail/case-send-core";
import { withClient } from "@/lib/mail/imap-tools";
import { MIA_ASKS } from "@/lib/cs-mia-batch";
import { miaUnhandled } from "@/lib/mia-launch";
import { clientBalance, partsSince } from "@/lib/primeflow";
import { SENT_ENTRY } from "@/lib/failure-checks-core";
import {
  balanceWork,
  type BalanceRead,
  costPerDay,
  isStalled,
  lauraWork,
  ms,
  newMailSince,
  provenAt,
  storeWork,
  validationWork,
  waitingForLaura,
  type D,
  type StoreRun,
  type WorkCase,
  type WorkChange,
} from "@/lib/routine-work-core";
import { teamSenders } from "@/lib/team-reminders";
import { AutomationRun } from "@/models/AutomationRun";
import { CsMiaMessage } from "@/models/CsMiaMessage";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Lê os dados que dizem se uma rotina tem trabalho (routine-work-core.ts). Só lê: nunca toca em casos, emails ou encomendas. */

type Wid = mongoose.Types.ObjectId;
type Json = Record<string, unknown>;

/** `lastLaunchAt`: último arranque pela app. `balance`: último saldo lido pela app. */
export type WorkContext = { lastLaunchAt: Date | null; balance: (BalanceRead & { at: Date }) | null };
/** `reasons` vazio = não há trabalho. `balance`: o saldo lido agora, a guardar só quando esta hora ficar tratada. */
export type Work = { reasons: string[]; balance?: BalanceRead };

/** Uma leitura que demore mais do que isto conta como falhada: a tarefa ainda tem de arrancar neste pedido. */
const READ_TIMEOUT_MS = 25_000;
export const UNREAD = "não se conseguiu confirmar se havia";

const db = () => mongoose.connection.db!;

async function workspace() {
  const b = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId miaChatJid teamChatJid").lean();
  if (!b) throw new Error("sem ligação do WhatsApp não se sabe de quem são os dados");
  return { wid: b.workspaceId as Wid, miaChatJid: b.miaChatJid ?? "", teamChatJid: b.teamChatJid ?? "" };
}

const sentEntry = new RegExp(SENT_ENTRY, "is");

/** Vários destes campos são gravados pelas rotinas e não estão no esquema do modelo: lê-se a coleção tal como está. */
async function readCases(wid: Wid, stores?: string[]): Promise<WorkCase[]> {
  const rows = await db()
    .collection("cs_cases")
    .find({ workspaceId: wid, deletedAt: null, ...(stores ? { store: { $in: stores } } : {}) })
    .project<Json>({
      ...Object.fromEntries(
        ["store", "status", "decision", "decidedAt", "updatedAt", "proposedReply", "sendState", "issueType", "emailFiledAt", "cancelSecondDueAt", "followUp", "addressChange", "addressAdjusted", "exchangeDraft", "compensation"].map((k) => [k, 1]),
      ),
      "timeline.at": 1,
      "timeline.summary": 1,
      "timeline.text": 1,
    })
    .toArray();
  return rows.map((r) => {
    const timeline = (Array.isArray(r.timeline) ? r.timeline : []) as WorkCase["timeline"];
    const state = r.sendState as { stage?: string; at?: D } | null | undefined;
    const sent = [state?.stage === "enviado" ? ms(state.at) : 0, ...timeline.filter((e) => sentEntry.test(`${e.summary ?? e.text ?? ""}`)).map((e) => ms(e.at))];
    return {
      store: String(r.store ?? ""),
      status: String(r.status ?? ""),
      decision: typeof r.decision === "string" ? r.decision : null,
      decidedAt: r.decidedAt as D,
      updatedAt: r.updatedAt as D,
      reply: String(r.proposedReply ?? ""),
      timeline,
      sentAt: new Date(Math.max(...sent)),
      issueType: String(r.issueType ?? ""),
      emailFiledAt: r.emailFiledAt as D,
      cancelSecondDueAt: r.cancelSecondDueAt as D,
      followUp: (r.followUp as WorkCase["followUp"]) ?? null,
      addressChange: (r.addressChange as WorkCase["addressChange"]) ?? null,
      addressAdjusted: (r.addressAdjusted as WorkCase["addressAdjusted"]) ?? null,
      exchangeDraft: (r.exchangeDraft as WorkCase["exchangeDraft"]) ?? null,
      compensation: (r.compensation as WorkCase["compensation"]) ?? null,
    };
  });
}

const readChanges = (wid: Wid, stores?: string[]) =>
  db()
    .collection("cs_changes")
    .find({ workspaceId: wid, deletedAt: null, ...(stores ? { store: { $in: stores } } : {}) })
    .project<WorkChange>({ _id: 0, store: 1, status: 1, updatedAt: 1, doneAt: 1 })
    .toArray();

/** Às 8:30 e às 16:30 a validação olha para tudo o que está por aprovar. Se uma falhar, faz-se na seguinte. */
const FULL_REVIEW: Schedule = { kind: "horas", times: ["08:30", "16:30"], tz: "Europe/Lisbon" };

type Coverage = { inboxRun?: Record<string, StoreRun>; pfBalance?: { at?: D; value?: number } | null; bossReviewAt?: D; bossSweepAt?: D; bossFullReviewAt?: D; chain?: { at?: D } | null; sendRun?: { at?: D } | null };
const readCoverage = async (wid: Wid): Promise<Coverage> => ((await db().collection("cs_mia_coverage").findOne({ workspaceId: wid })) as Coverage | null) ?? {};

/** Recados por fechar para esta rotina (agent_handoffs). */
const hasHandoff = async (wid: Wid, to: string) => Boolean(await db().collection("agent_handoffs").findOne({ workspaceId: wid, to, doneAt: null }, { projection: { _id: 1 } }));

/** A última hora certa, marcada no próprio Claude, que já passou. */
const certainSlot = (key: string, now: Date) => previousRun(routineOf(key)!.ifWork!.inClaude!.schedule, now)!;

const boxOf = (key: string) => senderOf(key === "rivasylt" ? "rivasylt-it" : key)!.mailbox;

/** Hora de chegada de cada email da caixa de entrada nos últimos dois dias. Só conta: não abre nem marca nenhum como lido. */
async function inboxDates(mailbox: string, now: Date): Promise<Date[]> {
  return withClient(await resolveMailbox(mailbox), async (c) => {
    const lock = await c.getMailboxLock("INBOX", { readOnly: true });
    try {
      const uids = await c.search({ since: new Date(now.getTime() - 2 * 86_400_000) }, { uid: true });
      // false = o servidor recusou a procura: não é o mesmo que não haver emails.
      if (!uids) throw new Error("a caixa não respondeu");
      if (!uids.length) return [];
      return (await c.fetchAll(uids, { uid: true, internalDate: true }, { uid: true })).map((m) => new Date(m.internalDate ?? now));
    } finally {
      lock.release();
    }
  });
}

/** Dias de encomendas com que se mede o custo de produto por dia. */
const COST_DAYS = 14;
/** Menos do que READ_TIMEOUT_MS: uma lista lenta não pode fazer perder os outros motivos. */
const COST_TIMEOUT_MS = 12_000;

/** Custo de produto por dia. null = não se conseguiu ler: o saldo fica para a hora seguinte, sem chamar a tarefa por isso. */
async function productCost(now: Date): Promise<number | null> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("a lista da PrimeFlow demorou demais")), COST_TIMEOUT_MS);
    });
    const { parts, complete } = await Promise.race([partsSince(new Date(now.getTime() - COST_DAYS * 86_400_000).toISOString().slice(0, 10)), late]);
    if (!complete) throw new Error("a lista da PrimeFlow veio a meio");
    return costPerDay(parts, COST_DAYS);
  } catch (e) {
    console.error("[trabalho das rotinas] custo por dia", e instanceof Error ? e.message : e);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

async function storeCheck(key: string, ctx: WorkContext, now: Date): Promise<Work> {
  const { wid } = await workspace();
  const mailbox = boxOf(key);
  const stores = storesOfMailbox(mailbox);
  const [cases, changes, cov, handoff, received, balance] = await Promise.all([
    readCases(wid, stores),
    readChanges(wid, stores),
    readCoverage(wid),
    hasHandoff(wid, key),
    inboxDates(mailbox, now),
    // Só a tarefa da RivaSylt trata do saldo da PrimeFlow.
    key === "rivasylt" ? clientBalance() : null,
  ]);
  const run = cov.inboxRun?.[key] ?? null;
  const certainAt = certainSlot(`caixa_${key}`, now);
  const since = newMailSince(run, now, new Date(Math.max(ms(certainAt), ms(ctx.lastLaunchAt))));
  const reasons = storeWork({ cases, changes, run, certainAt, newMail: received.filter((d) => d > since).length, handoff }, now);
  if (balance === null) return { reasons };
  // A mais recente das duas leituras: a da app ou a que a tarefa gravou.
  const own = ctx.balance;
  const theirs = typeof cov.pfBalance?.value === "number" ? { value: cov.pfBalance.value, at: ms(cov.pfBalance.at) } : null;
  const mine = own && (!theirs || own.at.getTime() > theirs.at);
  // Positivo e sem descer, não há limite que se passe: escusa-se de ler as encomendas.
  const last = mine ? own.value : (theirs?.value ?? null);
  if (balance >= 0 && (last === null || balance >= last)) return { reasons, balance: { value: balance, low: false } };
  const perDay = await productCost(now);
  if (perDay === null) return { reasons };
  // Da leitura da tarefa só se guarda o valor: mede-se com o limite de hoje, sem esquecer o aviso que a app já deu.
  const before = mine ? own : theirs && { value: theirs.value, low: balanceWork(theirs.value, own, perDay)?.low ?? false };
  const found = balanceWork(balance, before, perDay);
  return found ? { reasons: [...reasons, ...found.reasons], balance: { value: balance, low: found.low } } : { reasons };
}

async function sendCheck(ctx: WorkContext, now: Date): Promise<Work> {
  const { wid } = await workspace();
  const certainAt = certainSlot("emails_envio", now);
  const first = new Date(Math.min(ms(certainAt), ms(ctx.lastLaunchAt) || Infinity));
  // A tarefa pede a lista do que há para enviar em cada execução: é a prova de que correu.
  const proofs = (await AutomationRun.find({ key: "emails_envio", at: { $gte: first }, runId: { $not: /^sem_trabalho/ } }).select("at").lean()).map((r) => r.at);
  const certain = provenAt(certainAt, proofs);
  const launched = ctx.lastLaunchAt && provenAt(ctx.lastLaunchAt, proofs);
  const [reasons, handoff] = await Promise.all([sendWork(new Date(Math.max(ms(certain), ms(launched))), now), hasHandoff(wid, "envios")]);
  // Se a certa falhou, uma que a app tenha lançado depois já a substituiu.
  const missed = !certain && !(launched && launched > certainAt);
  return { reasons: [...reasons, ...(missed ? ["a execução certa de hoje não correu"] : []), ...(handoff ? ["recado de outra rotina"] : [])] };
}

async function lauraCheck(now: Date): Promise<Work> {
  const { parts, complete } = await partsSince(new Date(now.getTime() - 30 * 86_400_000).toISOString().slice(0, 10));
  if (!complete) throw new Error("a lista da PrimeFlow veio a meio");
  return { reasons: lauraWork(parts) };
}

async function validationCheck(now: Date): Promise<Work> {
  const { wid, miaChatJid, teamChatJid } = await workspace();
  const [cases, changes, cov, handoff, drafts, queued, unhandled, senders] = await Promise.all([
    readCases(wid),
    readChanges(wid),
    readCoverage(wid),
    hasHandoff(wid, "validacao"),
    CsMiaMessage.find({ workspaceId: wid, deletedAt: null, ...MIA_ASKS, status: "rascunho" }).select("updatedAt").lean<{ updatedAt?: Date }[]>(),
    WhatsAppOutbox.find({ workspaceId: wid, chatJid: miaChatJid, status: "por_aprovar" }).select("updatedAt").lean<{ updatedAt?: Date }[]>(),
    miaUnhandled(new Date(now.getTime() - 2 * 86_400_000)),
    teamSenders(wid, teamChatJid),
  ]);
  const laura = senders.filter((s) => /laura/i.test(s.name)).map((s) => s.jid);
  const boxes = ["rivasylt", "essenza-vera", "monique-amsterdam", "marlow-and-co"];
  const [said, stalled] = await Promise.all([
    WhatsAppMessage.findOne({ workspaceId: wid, chatJid: teamChatJid, senderJid: { $in: laura } }).sort({ at: -1 }).select("at").lean(),
    Promise.all(boxes.map(async (k) => (await inboxDates(boxOf(k), now)).filter((d) => isStalled(d, cov.inboxRun?.[k] ?? null, now)).length)),
  ]);
  // Sem se saber quem ela é, não se sabe se respondeu.
  if (!laura.length && cases.some((c) => waitingForLaura(c.timeline)?.askedAt)) throw new Error("a Laura não foi encontrada no grupo");
  const pending = [...drafts, ...queued].map((m) => ms(m.updatedAt));
  return {
    reasons: validationWork(
      {
        cases,
        changes,
        reviewedAt: cov.bossReviewAt,
        sweptAt: cov.bossSweepAt,
        runs: Object.values(cov.inboxRun ?? {}),
        dates: [cov.chain?.at, cov.pfBalance?.at, cov.sendRun?.at],
        stalledMail: stalled.reduce((a, b) => a + b, 0),
        miaToApproveAt: pending.length ? new Date(Math.max(...pending)) : null,
        miaUnhandled: unhandled,
        lauraSaidAt: said?.at,
        handoff,
        fullReviewAt: cov.bossFullReviewAt,
        fullReviewDueAt: previousRun(FULL_REVIEW, now),
      },
      now,
    ),
  };
}

function check(key: string, ctx: WorkContext, now: Date): Promise<Work> {
  if (key.startsWith("caixa_")) return storeCheck(key.slice("caixa_".length), ctx, now);
  if (key === "emails_envio") return sendCheck(ctx, now);
  if (key === "validacao") return validationCheck(now);
  if (key.startsWith("cotacoes_laura")) return lauraCheck(now);
  throw new Error(`sem verificação para «${key}»`);
}

/** Há trabalho para esta hora? Nunca lança: não conseguir ver não é o mesmo que não haver nada, e então a tarefa corre. */
export async function routineWork(key: string, ctx: WorkContext, now: Date): Promise<Work> {
  let timer: NodeJS.Timeout | undefined;
  try {
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error("a leitura demorou demais")), READ_TIMEOUT_MS);
    });
    return await Promise.race([Promise.resolve().then(() => check(key, ctx, now)), late]);
  } catch (e) {
    console.error("[trabalho das rotinas]", key, e instanceof Error ? e.message : e);
    return { reasons: [UNREAD] };
  } finally {
    clearTimeout(timer);
  }
}
