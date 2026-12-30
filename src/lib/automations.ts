import "server-only";
import mongoose from "mongoose";
import { launchRow, launchRunKey } from "@/lib/automation-launch";
import { launchProblem, launchSchedule } from "@/lib/automation-launch-core";
import { loadPauses } from "@/lib/automation-pause";
import { pauseTime } from "@/lib/automation-pause-core";
import {
  CLOUD_CHECKED,
  ROUTINES,
  inCloud,
  inboxRunOutcome,
  isLate,
  nextRun,
  outboxRoutine,
  sinceLabel,
  stopOf,
  untilLabel,
  wakesAndEnds,
  type InboxRun,
  type Routine,
} from "@/lib/automations-core";
import { destinoOf } from "@/lib/whatsapp-outbox";
import { AutomationLaunch, type AutomationLaunchDoc } from "@/models/AutomationLaunch";
import { AutomationRun } from "@/models/AutomationRun";
import { CsCase } from "@/models/CsCase";
import { CsMiaCoverage } from "@/models/CsMiaCoverage";
import { DbBackupState } from "@/models/DbBackup";
import { WebhookEvent } from "@/models/WebhookEvent";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Junta, para a página Automações, o que cada rotina fez nos últimos 7 dias. Só lê. */

export const PERIOD_DAYS = 7;
const LOG_LINES = 8;
/** Para se saber a última vez do que não acontece todas as semanas, procura-se mais atrás do que se conta. */
const LOOK_BACK_DAYS = 60;

export type RoutineState = "ligada" | "parada" | "atrasada" | "sem_arranque" | "por_ligar" | "sem_registo";
export type LogLine = { at: string; text: string; failed: boolean };
export type RoutineView = Pick<Routine, "key" | "group" | "label" | "does" | "unit" | "every" | "stop" | "noStop"> & {
  state: RoutineState;
  /** Corre na nuvem, no Claude: dia em que se confirmou lá que está ligada; "" quando é a app a lançá-la e o sabe. */
  cloud: string | null;
  /** false = não deixa na app nenhuma prova de que correu. */
  records: boolean;
  /** Quem parou e quando; global = foi o «Parar tudo». */
  paused: { text: string; global: boolean } | null;
  /** null = a app não tem registo. */
  ok: number | null;
  failed: number | null;
  last: string;
  next: string;
  /** Mensagens aprovadas à espera de sair. */
  waiting: number;
  /** Quem lança a tarefa do Claude. null = a rotina não tem tarefa que a app possa lançar. */
  launch: { by: "app" | "claude"; /** Sem horário: quando arranca. null = à hora marcada. */ onEvent: string | null; /** Só lança se houver trabalho; inClaude é a hora que fica marcada no Claude. */ ifWork: { inClaude: string | null } | null; hasKey: boolean; problem: string; last: string } | null;
  log: LogLine[];
};

type Fact = { at: Date; ok: number; failed: number; text: string };
type Id = mongoose.Types.ObjectId;

const stamp = (d: Date) => d.toLocaleString("pt-PT", { timeZone: "Europe/Lisbon", day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).replace(", ", " ");
/** Uma reserva por confirmar há mais do que isto não acabou bem. */
const STUCK_MS = 10 * 60_000;

async function emailFacts(workspaceId: Id, since: Date, now: Date): Promise<Fact[]> {
  const [sent, bad] = await Promise.all([
    CsCase.aggregate<{ at: Date; auto: boolean; order: string }>([
      { $match: { workspaceId, "timeline.at": { $gte: since } } },
      { $project: { orderNumber: 1, "timeline.at": 1, "timeline.summary": 1 } },
      { $unwind: "$timeline" },
      { $match: { "timeline.at": { $gte: since }, "timeline.summary": /^Resposta (aprovada enviada pela ligação de email|enviada automaticamente|(aprovada|automática) enviada; registada)/ } },
      { $project: { _id: 0, at: "$timeline.at", order: "$orderNumber", auto: { $regexMatch: { input: "$timeline.summary", regex: /^Resposta (enviada automaticamente|automática)/ } } } },
    ]),
    CsCase.find({
      workspaceId,
      deletedAt: null,
      $or: [
        { "sendState.stage": "falhou", "sendState.at": { $gte: since } },
        { "sendState.stage": "a_enviar", "sendState.at": { $gte: since, $lt: new Date(now.getTime() - STUCK_MS) } },
      ],
    })
      .select("orderNumber sendState")
      .lean(),
  ]);
  return [
    ...sent.map((s) => ({ at: s.at, ok: 1, failed: 0, text: `Email enviado${s.auto ? " sem aprovação" : ""}, ${s.order || "sem encomenda"}` })),
    ...bad.map((c) => ({ at: c.sendState!.at!, ok: 0, failed: 1, text: `Email por enviar, ${c.orderNumber || "sem encomenda"}: ${c.sendState!.error || "ficou a meio"}` })),
  ];
}

async function compensationFacts(workspaceId: Id, since: Date, now: Date): Promise<Fact[]> {
  const rows = await CsCase.find({
    workspaceId,
    deletedAt: null,
    $or: [
      { "compensation.status": "executada", "compensation.executedAt": { $gte: since } },
      // Uma tentativa falhada volta a «confirmada» para se repetir, com o erro escrito.
      { "compensation.status": { $in: ["falhada", "confirmada"] }, "compensation.error": { $nin: ["", null] }, "compensation.lastAttemptAt": { $gte: since } },
      { "compensation.status": "em_execucao", "compensation.startedAt": { $gte: since, $lt: new Date(now.getTime() - STUCK_MS) } },
    ],
  })
    .select("orderNumber compensation")
    .lean();
  return rows.flatMap((r) => {
    const c = r.compensation!;
    const done = c.status === "executada";
    const at = done ? c.executedAt : c.status === "em_execucao" ? c.startedAt : c.lastAttemptAt;
    const order = r.orderNumber || "sem encomenda";
    return at ? [{ at, ok: done ? 1 : 0, failed: done ? 0 : 1, text: done ? `Feito, ${order}` : `Não ficou feito, ${order}` }] : [];
  });
}

const FAILED_TEXT: Record<string, string> = { falhou: "Não saiu", por_confirmar: "Saiu sem confirmação: ver o grupo" };

/** Mensagens de WhatsApp por rotina, e quantas aprovadas estão à espera. */
async function outboxFacts(workspaceId: Id, since: Date) {
  const [bridge, rows] = await Promise.all([
    WhatsAppBridge.findOne({ key: "default", workspaceId }).select("-authState").lean(),
    WhatsAppOutbox.find({
      workspaceId,
      $or: [{ status: "enviada", sentAt: { $gte: since } }, { status: { $in: ["falhou", "por_confirmar"] }, updatedAt: { $gte: since } }, { status: "aprovada" }],
    })
      .select("chatJid kind status sentAt updatedAt")
      .lean(),
  ]);
  const facts = new Map<string, Fact[]>();
  const waiting = new Map<string, number>();
  for (const r of rows) {
    const key = outboxRoutine(destinoOf(bridge, r.chatJid), r.kind);
    if (r.status === "aprovada") {
      waiting.set(key, (waiting.get(key) ?? 0) + 1);
      continue;
    }
    const sent = r.status === "enviada";
    const fact = { at: sent ? r.sentAt! : r.updatedAt, ok: sent ? 1 : 0, failed: sent ? 0 : 1, text: sent ? "Enviada" : (FAILED_TEXT[r.status] ?? "") };
    facts.set(key, [...(facts.get(key) ?? []), fact]);
  }
  return { bridge, facts, waiting };
}

/** Última execução de cada tarefa do Claude que deixa prova na base, mesmo que ainda não esteja no registo. */
async function claudeLast(workspaceId: Id, now: Date): Promise<Map<string, { at: Date; failed: boolean; error: string }>> {
  const [d] = await CsMiaCoverage.aggregate<{ inboxRun?: Record<string, InboxRun>; supplyChainRoutine?: { at?: Date | null }; bossReviewAt?: Date | null }>([
    { $match: { workspaceId } },
    { $project: { inboxRun: 1, supplyChainRoutine: 1, bossReviewAt: 1 } },
  ]);
  const out = new Map<string, { at: Date; failed: boolean; error: string }>();
  for (const [store, r] of Object.entries(d?.inboxRun ?? {})) {
    const o = inboxRunOutcome(r, now);
    // A meio de uma execução, a última vez é o início dela.
    if (r.startedAt) out.set(`caixa_${store}`, { at: r.startedAt, failed: o?.ok === false, error: o?.error ?? "" });
  }
  if (d?.supplyChainRoutine?.at) out.set("supply_chain", { at: d.supplyChainRoutine.at, failed: false, error: "" });
  if (d?.bossReviewAt) out.set("validacao", { at: d.bossReviewAt, failed: false, error: "" });
  return out;
}

const later = (a: Date | null | undefined, b: Date | null) => (a && (!b || a > b) ? a : b);

const runText = (r: { ok?: number | null; failed?: number | null; note?: string | null; error?: string | null }) =>
  r.failed ? [r.note, r.error || "Com erro"].filter(Boolean).join(": ") : r.note || (Number(r.ok) > 1 ? `Correu bem (${r.ok})` : "Correu bem");

/** logSince: "" = ainda sem registo de execuções; null = o registo cobre o período todo. */
export async function loadAutomations(workspace: string, now = new Date()): Promise<{ routines: RoutineView[]; logSince: string | null }> {
  const workspaceId = new mongoose.Types.ObjectId(workspace);
  const since = new Date(now.getTime() - PERIOD_DAYS * 86_400_000);
  const far = new Date(now.getTime() - LOOK_BACK_DAYS * 86_400_000);
  const pauses = await loadPauses();
  const [emails, compensations, outbox, claude, backup, runs, totals, oldest, orders, lastOrder, launches] = await Promise.all([
    emailFacts(workspaceId, far, now),
    compensationFacts(workspaceId, far, now),
    outboxFacts(workspaceId, far),
    claudeLast(workspaceId, now),
    DbBackupState.findOne({ key: "default" }).select("enabledAt lastSuccessAt").lean(),
    AutomationRun.aggregate<{ _id: string; rows: { at: Date; ok: number; failed: number; note: string; error: string }[] }>([
      { $sort: { at: -1 } },
      // Uma verificação sem nada a fazer mostra-se em «última vez», não no histórico.
      { $match: { $or: [{ ok: { $gt: 0 } }, { failed: { $gt: 0 } }] } },
      { $group: { _id: "$key", rows: { $push: { at: "$at", ok: "$ok", failed: "$failed", note: "$note", error: "$error" } } } },
      { $project: { rows: { $slice: ["$rows", LOG_LINES] } } },
    ]),
    AutomationRun.aggregate<{ _id: string; ok: number; failed: number; last: Date }>([
      {
        $group: {
          _id: "$key",
          ok: { $sum: { $cond: [{ $gte: ["$at", since] }, "$ok", 0] } },
          failed: { $sum: { $cond: [{ $gte: ["$at", since] }, "$failed", 0] } },
          last: { $max: "$at" },
        },
      },
    ]),
    AutomationRun.findOne({}).sort({ at: 1 }).select("at").lean(),
    WebhookEvent.countDocuments({ workspaceId, processedAt: { $gte: since } }),
    WebhookEvent.findOne({ workspaceId }).sort({ _id: -1 }).select("processedAt").lean(),
    AutomationLaunch.find({}).lean<AutomationLaunchDoc[]>(),
  ]);

  const facts = new Map(outbox.facts).set("emails_envio", emails).set("compensacoes", compensations);
  const lastBridge = outbox.bridge?.lastRunAt ?? null;

  const routines = ROUTINES.map((r): RoutineView => {
    const total = totals.find((t) => t._id === r.key);
    const own = [...(facts.get(r.key) ?? [])].sort((a, b) => b.at.getTime() - a.at.getTime());
    const proof = claude.get(r.key);
    let ok: number | null = null;
    let failed: number | null = null;
    let last: Date | null = total?.last ?? null;
    let log: LogLine[] = [];

    if (r.key === "encomendas_webhook") {
      // Os erros só se guardam desde que há registo de execuções.
      failed = oldest ? (total?.failed ?? 0) : null;
      ok = Math.max(0, orders - (failed ?? 0));
      last = lastOrder?.processedAt ?? null;
    } else if (r.source === "dados") {
      const week = own.filter((f) => f.at >= since);
      ok = week.reduce((n, f) => n + f.ok, 0);
      failed = week.reduce((n, f) => n + f.failed, 0);
      if (own[0] && (!last || own[0].at > last)) last = own[0].at;
      log = own.slice(0, LOG_LINES).map((f) => ({ at: stamp(f.at), text: f.text, failed: f.failed > 0 }));
    } else if (r.source === "registo") {
      if (total) {
        ok = total.ok;
        failed = r.noErrors ? null : total.failed;
      }
      if (proof && (!last || proof.at > last)) last = proof.at;
    }
    if (r.source === "registo" || r.key === "encomendas_webhook")
      log = (runs.find((x) => x._id === r.key)?.rows ?? []).map((x) => ({ at: stamp(x.at), text: runText(x), failed: x.failed > 0 }));
    // Antes de haver registo, a leitura do WhatsApp já dizia a hora da última.
    if (r.key === "ponte" && !last) last = lastBridge;

    const task = r.claudeTask ? launches.find((x) => x.key === r.key) : undefined;
    const byApp = Boolean(task?.enabled);
    const stop = stopOf(r, byApp);
    const p = stop ? pauses.of(r.key) : null;
    // Com «Parar tudo», as tarefas do Claude leem o aviso e terminam; as que a app lança nem arrancam.
    const ends = pauses.all.paused && (byApp || wakesAndEnds(r));
    // Com a app a lançar só com trabalho, as horas dela e a que fica no Claude são, juntas, as do horário completo.
    const schedule = byApp && !r.ifWork ? launchSchedule(r) : r.schedule;
    const problem = task ? launchProblem(r, launchRow(task), Boolean(p?.paused || ends), later(p?.resumedAt, pauses.all.resumedAt), now) : null;
    if (byApp) {
      const starts = totals.find((t) => t._id === launchRunKey(r.key));
      failed = (failed ?? 0) + (starts?.failed ?? 0);
      // Sem outra prova, conta-se o arranque: a app não sabe se a tarefa acabou.
      if (r.source === "nenhuma") {
        ok = starts?.ok ?? 0;
        last = later(task?.lastLaunchAt, later(task?.quietAt, null));
      }
      if (r.source === "nenhuma" || starts?.failed) {
        const rows = (runs.find((x) => x._id === launchRunKey(r.key))?.rows ?? []).filter((x) => r.source === "nenhuma" || x.failed > 0);
        log = [...rows.map((x) => ({ at: stamp(x.at), text: runText(x), failed: x.failed > 0 })), ...log].slice(0, LOG_LINES);
      }
    }
    const off = (r.key === "copia" && !backup?.enabledAt) || Boolean(r.onEvent && !byApp);
    if (r.key === "copia" && backup?.lastSuccessAt && (!last || backup.lastSuccessAt > last)) last = backup.lastSuccessAt;
    // A procura de falhas corre mesmo com a leitura do WhatsApp parada: conta a partir da sua última vez.
    const next = nextRun(schedule, now, r.key === "controlo_falhas" ? (last ?? lastBridge) : lastBridge);
    // As mensagens dependem da leitura do WhatsApp: sem mensagens prontas, não estão atrasadas.
    const bridgeStopped = (r.schedule.kind === "ponte" || r.onEvent?.source === "mia") && r.key !== "ponte" && r.key !== "controlo_falhas" && pauses.of("ponte").paused;
    // Os emails só se atrasam quando ninguém foi ver se havia algum para enviar.
    // Enquanto esteve parada não falhou nenhuma hora: conta a partir de quando se retomou.
    const from = (d: Date | null) => d && [pauses.of(r.key).resumedAt, pauses.all.resumedAt, byApp ? task?.enabledAt : null].reduce<Date>((a, x) => later(x, a) ?? a, d);
    const timed = { ...r, schedule };
    const late = r.key === "emails_envio" ? isLate(timed, from(total?.last ?? null), now) : !bridgeStopped && r.source !== "dados" && isLate(timed, from(last), now);
    const quiet = Boolean(byApp && last && task?.quietAt && task.quietAt >= last);
    const known = last !== null || ok !== null;
    const state: RoutineState = p?.paused || ends ? "parada" : off ? "por_ligar" : problem ? "sem_arranque" : (r.source === "nenhuma" && !byApp) || !known ? "sem_registo" : late ? "atrasada" : "ligada";
    return {
      key: r.key,
      group: r.group,
      label: r.label,
      does: r.does,
      unit: byApp && r.source === "nenhuma" ? "arranques" : r.unit,
      every: (byApp && r.launchEvery) || r.every,
      stop,
      noStop: stop ? undefined : r.noStop,
      state,
      cloud: inCloud(r) ? (byApp ? "" : CLOUD_CHECKED) : null,
      records: byApp || r.source !== "nenhuma" || Boolean(r.onEvent),
      paused: p?.paused ? { text: `${p.pausedByName ? `por ${p.pausedByName} ` : ""}${p.pausedAt ? `a ${pauseTime(p.pausedAt)}` : ""}`.trim(), global: !p.routine } : ends ? { text: byApp && !r.ifWork?.inClaude ? "pelo «Parar tudo»: não arranca e não gasta uso" : "pelo «Parar tudo»: a tarefa ainda acorda, lê o aviso e termina", global: true } : null,
      ok,
      failed,
      last: last ? `${sinceLabel(last, now)}${quiet ? ", sem trabalho" : ""}` : r.source === "nenhuma" && !byApp && !r.onEvent ? "Ainda não grava resultados aqui" : "Ainda nenhuma",
      next: p?.paused || ends ? "Quando retomar" : off ? "Quando a ligar" : bridgeStopped ? "Quando retomar a leitura do WhatsApp" : r.schedule.kind === "quando" ? r.schedule.when : next ? untilLabel(next, now) : "Sem hora marcada",
      waiting: outbox.waiting.get(r.key) ?? 0,
      launch: r.claudeTask
        ? { by: byApp ? "app" : "claude", onEvent: r.onEvent?.when ?? null, ifWork: r.ifWork ? { inClaude: r.ifWork.inClaude?.text ?? null } : null, hasKey: Boolean(task), problem: problem ? `${stamp(problem.slot)}: ${problem.text}` : "", last: byApp && task?.lastLaunchAt ? sinceLabel(task.lastLaunchAt, now) : "" }
        : null,
      log,
    };
  });
  return { routines, logSince: oldest?.at && oldest.at > since ? stamp(oldest.at) : oldest ? null : "" };
}
