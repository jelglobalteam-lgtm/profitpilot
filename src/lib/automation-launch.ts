import "server-only";
import { recordRun } from "@/lib/automation-log";
import {
  EVENT_LAUNCH_TEXT,
  HELD_LAUNCH_TEXT,
  LAUNCH_TEXT,
  fireOutcome,
  launchPause,
  launchProblem,
  launchStep,
  readLaunchKey,
  type LaunchEvent,
  type LaunchRow,
  type LaunchState,
} from "@/lib/automation-launch-core";
import { loadPauses } from "@/lib/automation-pause";
import { routineOf, type LaunchSource } from "@/lib/automations-core";
import { decrypt, encrypt } from "@/lib/crypto";
import { connectToDatabase } from "@/lib/db";
import { miaLaunchEvent } from "@/lib/mia-launch";
import type { Work } from "@/lib/routine-work";
import { AutomationLaunch, type AutomationLaunchDoc } from "@/models/AutomationLaunch";
import { AutomationPause } from "@/models/AutomationPause";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";

/** Chave dos arranques em automation_runs: à parte, porque arrancar não prova que a tarefa fez o trabalho. */
export const launchRunKey = (key: string) => `arranque_${key}`;

export const launchRow = (d: AutomationLaunchDoc): LaunchRow & { error: string } => ({
  enabled: d.enabled,
  enabledAt: d.enabledAt ?? null,
  lastSlot: d.lastSlot ?? null,
  state: (d.state ?? "ok") as LaunchState,
  claimedAt: d.claimedAt ?? null,
  nextTryAt: d.nextTryAt ?? null,
  error: d.error ?? "",
});

async function fire(url: string, token: string, text: string): Promise<{ status: number | null; retryAfterS: number | null }> {
  try {
    const r = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "anthropic-version": "2023-06-01", "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      signal: AbortSignal.timeout(20_000),
      redirect: "error",
    });
    return { status: r.status, retryAfterS: Number(r.headers.get("retry-after")) || null };
  } catch {
    return { status: null, retryAfterS: null };
  }
}

export type EventRow = {
  enabledAt: Date | null;
  /** Último trabalho que já teve arranque. */
  lastSlot: Date | null;
  /** Quando foi esse arranque. null se foi recusado: aí não há nada a correr, e quem repete é o estado «repetir». */
  startedAt: Date | null;
  /** Quantas vezes já se repetiu por a execução acabar sem o tratar. */
  retries: number;
  resumedAt: Date | null;
  /** O último arranque foi recusado ou ficou sem resposta: ver se o trabalho ainda está por fazer. */
  unsure: boolean;
};

/** Quem diz se há trabalho para cada tarefa sem horário. "tratado" = o de um arranque falhado já foi feito por outra tarefa. */
const EVENTS: Record<LaunchSource, (row: EventRow, now: Date) => Promise<LaunchEvent | "tratado" | null>> = { mia: miaLaunchEvent };

async function launchOne(d: AutomationLaunchDoc, now: Date): Promise<void> {
  const r = routineOf(d.key);
  if (!r?.claudeTask) return;
  // O estado das paragens lê-se aqui, mesmo antes de reservar: se a leitura falhar, nada arranca.
  const pauses = await loadPauses();
  const p = launchPause(pauses.all, pauses.of(d.key));
  const row = launchRow(d);
  const event =
    r.onEvent && !p.paused
      ? await EVENTS[r.onEvent.source]({
          enabledAt: row.enabledAt,
          lastSlot: row.lastSlot,
          // Sem resposta, pode ter arrancado: conta como a correr.
          startedAt: ["ok", "por_confirmar"].includes(row.state) ? row.claimedAt : null,
          retries: d.retries ?? 0,
          resumedAt: p.resumedAt,
          unsure: ["repetir", "por_confirmar"].includes(row.state),
        }, now)
      : null;
  const step = launchStep(r, row, p.paused, p.resumedAt, now, event === "tratado" ? null : event);
  const repeated = event !== null && event !== "tratado" && event.again;

  // Só avança quem encontrar o registo como o leu: duas verificações ao mesmo tempo nunca lançam duas vezes.
  const claim = async (set: Partial<LaunchRow> & { error: string; retries?: number }) =>
    (await AutomationLaunch.updateOne(
      { _id: d._id, enabled: true, enabledAt: d.enabledAt, url: d.url, lastSlot: d.lastSlot ?? null, state: d.state, claimedAt: d.claimedAt ?? null },
      { $set: set },
    )).modifiedCount === 1;
  let work: Work | null = null;
  const log = (at: Date, ok: boolean, error = "") =>
    step.do !== "nada" && recordRun(launchRunKey(d.key), { runId: (repeated ? now : step.slot).toISOString(), at, ok: ok ? 1 : 0, failed: ok ? 0 : 1, note: ok ? ["Arrancou", work?.reasons.join(", ")].filter(Boolean).join(": ") : "", error });

  if (step.do === "nada") {
    // O trabalho de um arranque recusado ou sem resposta já foi feito por outra tarefa: o aviso deixa de fazer sentido.
    if (event === "tratado") await claim({ state: "ok", nextTryAt: null, error: "" });
    return;
  }
  if (step.do === "saltar") {
    await claim({ lastSlot: step.slot, state: "ok", claimedAt: null, nextTryAt: null, error: "" });
    return;
  }
  if (step.do === "perdida" || step.do === "por_confirmar") {
    const error = step.do === "perdida" ? "Passou a hora sem conseguir arrancar." : "O arranque ficou a meio: pode ter corrido ou não.";
    if (await claim({ lastSlot: step.slot, state: step.do, claimedAt: r.onEvent ? row.claimedAt : null, nextTryAt: null, error })) await log(now, false, error);
    return;
  }

  const checks = Boolean(r.ifWork) && !step.unchecked;
  if (!(await claim({ lastSlot: step.slot, state: checks ? "a_verificar" : "a_lancar", claimedAt: now, nextTryAt: null, error: "", ...(r.onEvent ? { retries: repeated ? (d.retries ?? 0) + 1 : step.slot.getTime() === d.lastSlot?.getTime() ? (d.retries ?? 0) : 0 } : {}) }))) return;
  const mine = { _id: d._id, state: "a_lancar" as const, claimedAt: now };
  const slot = step.slot;
  const checking = { ...mine, state: "a_verificar" as const };
  if (checks) {
    // Só aqui: este módulo carrega-se em todas as páginas, e a verificação traz o email e a PrimeFlow atrás.
    const { routineWork } = await import("@/lib/routine-work");
    work = await routineWork(d.key, { lastLaunchAt: d.lastLaunchAt ?? null, balance: d.balance ? { value: Number(d.balance.value), low: Boolean(d.balance.low), at: d.balance.at ?? new Date(0) } : null }, now);
  }
  const balance = work?.balance === undefined ? {} : { balance: { ...work.balance, at: now } };
  if (work && !work.reasons.length) {
    // Viu e não havia nada: a hora fica tratada, sem arranque e sem gastar uso.
    const kept = await AutomationLaunch.updateOne(checking, { $set: { state: "ok", claimedAt: null, quietAt: now, ...balance } });
    if (kept.modifiedCount) await recordRun(d.key, { runId: `sem_trabalho_${slot.toISOString()}`, at: now, ok: 0, failed: 0, note: "Sem trabalho" });
    return;
  }
  // A partir daqui a tarefa pode ter sido chamada: se isto ficar a meio, já não se repete.
  if (checks && !(await AutomationLaunch.updateOne(checking, { $set: { state: "a_lancar" } })).modifiedCount) return;
  let token: string | null = null;
  try {
    token = decrypt(d.tokenEncrypted);
  } catch {
    // Sem chave legível não se chama ninguém.
  }
  // Alguém pode ter carregado em «Parar» entretanto.
  const again = await loadPauses();
  if (launchPause(again.all, again.of(d.key)).paused) {
    await AutomationLaunch.updateOne(mine, { $set: { state: "ok", claimedAt: null, ...(r.onEvent ? { lastSlot: d.lastSlot ?? null, state: d.state, claimedAt: d.claimedAt ?? null, retries: d.retries ?? 0 } : {}) } });
    return;
  }
  const held = event !== null && event !== "tratado" && event.held;
  const answer = token ? await fire(d.url, token, held ? HELD_LAUNCH_TEXT : r.onEvent ? EVENT_LAUNCH_TEXT[r.onEvent.source] : LAUNCH_TEXT) : { status: 401, retryAfterS: null };
  const out = fireOutcome(answer.status, answer.retryAfterS, new Date());
  await AutomationLaunch.updateOne(mine, {
    // O saldo só fica visto quando a tarefa arrancou: recusada, a hora seguinte volta a dar por ele.
    $set: { state: out.state, error: out.error, nextTryAt: out.nextTryAt, ...(out.state === "ok" ? { lastLaunchAt: now, ...balance } : {}) },
  });
  await log(now, out.state === "ok", out.error);
}

/** Lança o que já passou da hora. Chamado depois da resposta a cada pedido da ponte e a cada aviso do Shopify. */
export async function launchDue(now = new Date()): Promise<void> {
  try {
    await connectToDatabase();
    const rows = await AutomationLaunch.find({ enabled: true }).lean<AutomationLaunchDoc[]>();
    await Promise.all(
      rows.map((d) => launchOne(d, now).catch((e) => console.error("[arranque de tarefas]", d.key, e instanceof Error ? e.message : e))),
    );
  } catch (e) {
    console.error("[arranque de tarefas]", e instanceof Error ? e.message : e);
  }
}

/** O que a app viu e lançou de cada rotina que tem a seu cargo, para o controlo de falhas. Só as ligadas. */
export async function launchSeen(): Promise<Map<string, { quietAt: Date | null; launchedAt: Date | null }>> {
  await connectToDatabase();
  const rows = await AutomationLaunch.find({ enabled: true }).select("key quietAt lastLaunchAt").lean();
  return new Map(rows.map((d) => [d.key, { quietAt: d.quietAt ?? null, launchedAt: d.lastLaunchAt ?? null }]));
}

export type LaunchIssue = { key: string; label: string; slot: Date; text: string };

/** Tarefas que deviam ter arrancado e não arrancaram, ou de que não se sabe. */
export async function launchIssues(now = new Date()): Promise<LaunchIssue[]> {
  await connectToDatabase();
  const rows = await AutomationLaunch.find({ enabled: true }).lean<AutomationLaunchDoc[]>();
  if (!rows.length) return [];
  const pauses = await loadPauses();
  return rows.flatMap((d) => {
    const r = routineOf(d.key);
    if (!r) return [];
    const p = launchPause(pauses.all, pauses.of(d.key));
    const problem = launchProblem(r, launchRow(d), p.paused, p.resumedAt, now);
    return problem ? [{ key: d.key, label: r.label, ...problem }] : [];
  });
}

/** Guarda o endereço e a chave de uma tarefa. Não liga nada; com o mesmo endereço, se já estava ligada, continua. */
export async function saveLaunchKey(key: string, rawUrl: string, rawToken: string, byName: string): Promise<{ error: string } | { turnedOff: boolean }> {
  const fail = (error: string) => ({ error });
  if (!routineOf(key)?.claudeTask) return fail("Esta rotina não tem uma tarefa do Claude.");
  const v = readLaunchKey(rawUrl, rawToken);
  if ("error" in v) return v;
  await connectToDatabase();
  if (await AutomationLaunch.exists({ url: v.url, key: { $ne: key } })) return fail("Este endereço já está noutra rotina: confirme se abriu a tarefa certa.");
  if (await WorkspaceAccessCredential.exists({ url: v.url, deletedAt: null })) return fail("Este endereço é o da tarefa que responde no grupo da equipa: abra a tarefa desta rotina.");
  const before = await AutomationLaunch.findOne({ key }).select("url enabled lastSlot").lean();
  const changed = Boolean(before && before.url !== v.url);
  await AutomationLaunch.updateOne(
    { key },
    {
      $set: {
        url: v.url,
        tokenEncrypted: encrypt(v.token),
        updatedByName: byName,
        // Outra tarefa: volta a ficar desligada até se confirmar que lhe tiraram o horário.
        ...(changed ? { enabled: false } : {}),
      },
    },
    { upsert: true },
  );
  // Recusada antes com a chave antiga: ainda vai a tempo, se a hora marcada foi há pouco e ninguém lhe pegou entretanto.
  if (before?.lastSlot && !changed) await AutomationLaunch.updateOne({ key, state: "falhou", lastSlot: before.lastSlot }, { $set: { state: "repetir", nextTryAt: null } });
  return { turnedOff: changed && Boolean(before?.enabled) };
}

/** Passa o arranque para a app, a partir da próxima hora marcada, ou devolve-o ao Claude. */
export async function setLaunchEnabled(key: string, on: boolean, byName: string): Promise<string> {
  await connectToDatabase();
  const now = new Date();
  const r = await AutomationLaunch.updateOne(
    { key, enabled: !on },
    { $set: { enabled: on, updatedByName: byName, ...(on ? { enabledAt: now, lastLaunchAt: null, quietAt: null, balance: null, lastSlot: null, state: "ok", claimedAt: null, nextTryAt: null, error: "" } : {}) } },
  );
  // Sem botão próprio, devolvida ao Claude volta a correr: a paragem deixa de valer, e não fica esquecida.
  if (!on && !routineOf(key)?.stop) await AutomationPause.updateOne({ key, paused: true }, { $set: { paused: false, resumedAt: now, resumedByName: byName } });
  return r.matchedCount || (await AutomationLaunch.exists({ key, enabled: on })) ? "" : "Falta guardar primeiro o endereço e a chave.";
}
