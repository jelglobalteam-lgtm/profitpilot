import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RUNNING, type PauseState } from "@/lib/automation-pause-core";
import { fireOutcome, launchPause, launchProblem, launchSchedule, launchStep, readLaunchKey, type LaunchRow } from "@/lib/automation-launch-core";
import { ROUTINES, nextRun, routineOf, stopOf } from "@/lib/automations-core";

const at = (s: string) => new Date(s);
const relatorio = routineOf("relatorio")!; // 8:17 de Lisboa
const row = (o: Partial<LaunchRow> = {}): LaunchRow => ({ enabled: true, enabledAt: at("2026-12-23T12:00:00Z"), lastSlot: null, state: "ok", claimedAt: null, nextTryAt: null, ...o });
const slot = at("2026-12-24T08:17:00Z");
const step = (o: Partial<LaunchRow>, now: string, paused = false, resumedAt: Date | null = null, r = relatorio) => launchStep(r, row(o), paused, resumedAt, at(now));

describe("arranque das tarefas do Claude pela app", () => {
  it("lança depois da hora, uma só vez, e nunca antes nem com a app desligada", () => {
    assert.equal(step({}, "2026-12-24T08:16:59Z").do, "nada");
    assert.deepEqual(step({}, "2026-12-24T08:25:00Z"), { do: "lancar", slot });
    assert.equal(step({ lastSlot: slot }, "2026-12-24T08:40:00Z").do, "nada");
    assert.equal(step({ enabled: false }, "2026-12-24T08:25:00Z").do, "nada");
  });

  it("ao passar para a app não lança a hora que o Claude já tratou", () => {
    assert.equal(step({ enabledAt: at("2026-12-24T08:18:00Z") }, "2026-12-24T08:25:00Z").do, "nada");
  });

  it("parada não lança, e ao retomar não recupera as horas que passaram", () => {
    assert.deepEqual(step({}, "2026-12-24T08:25:00Z", true), { do: "saltar", slot });
    assert.equal(step({}, "2026-12-24T08:25:00Z", false, at("2026-12-24T08:20:00Z")).do, "saltar");
    assert.equal(step({}, "2026-12-24T08:25:00Z", false, at("2026-12-24T08:10:00Z")).do, "lancar");
    // Parada também trava a repetição de um arranque recusado.
    assert.equal(step({ lastSlot: slot, state: "repetir" }, "2026-12-24T08:40:00Z", true).do, "saltar");
  });

  it("o «Parar tudo» trava os arranques de tudo, mesmo do que só lê", () => {
    const stopped: PauseState = { paused: true, pausedAt: at("2026-12-23T10:00:00Z"), pausedByName: "Ana", resumedAt: null };
    assert.equal(launchPause(stopped, RUNNING).paused, true);
    assert.equal(launchPause(RUNNING, stopped).paused, true);
    assert.equal(launchPause(RUNNING, RUNNING).paused, false);
    const a = at("2026-12-23T10:00:00Z");
    const b = at("2026-12-23T11:00:00Z");
    assert.deepEqual(launchPause({ ...RUNNING, resumedAt: b }, { ...RUNNING, resumedAt: a }).resumedAt, b);
  });

  it("passada a janela diz que se perdeu, em vez de lançar fora de horas", () => {
    assert.equal(step({}, "2026-12-24T09:47:00Z").do, "lancar");
    assert.equal(step({}, "2026-12-24T09:48:00Z").do, "perdida");
    const emails = routineOf("emails_envio")!;
    assert.equal(step({}, "2026-12-24T09:34:00Z", false, null, emails).do, "perdida");
    assert.deepEqual(step({}, "2026-12-24T10:40:00Z", false, null, emails), { do: "lancar", slot: at("2026-12-24T10:35:00Z") });
  });

  it("uma chamada a meio não se repete: fica por confirmar", () => {
    const busy = { lastSlot: slot, state: "a_lancar" as const, claimedAt: at("2026-12-24T08:25:00Z") };
    assert.equal(step(busy, "2026-12-24T08:26:00Z").do, "nada");
    assert.equal(step(busy, "2026-12-24T08:31:00Z").do, "por_confirmar");
    assert.equal(step({ lastSlot: slot, state: "por_confirmar" }, "2026-12-24T08:40:00Z").do, "nada");
  });

  it("uma verificação a meio, sem nada chamado, acaba por lançar sem verificar outra vez", () => {
    const box = routineOf("caixa_essenza-vera")!;
    const due = at("2026-12-24T17:20:00Z");
    const s = (now: string, paused = false) => step({ lastSlot: due, state: "a_verificar", claimedAt: at("2026-12-24T17:25:00Z") }, now, paused, null, box);
    assert.equal(s("2026-12-24T17:26:00Z").do, "nada");
    assert.deepEqual(s("2026-12-24T17:40:00Z"), { do: "lancar", slot: due, unchecked: true });
    assert.equal(s("2026-12-24T17:40:00Z", true).do, "saltar");
    assert.equal(s("2026-12-24T19:00:00Z").do, "perdida");
  });

  it("só repete o que o Claude recusou por estar cheio ou com erro, depois do tempo pedido", () => {
    const now = at("2026-12-24T08:25:00Z");
    assert.equal(fireOutcome(200, null, now).state, "ok");
    assert.equal(fireOutcome(null, null, now).state, "por_confirmar");
    for (const s of [400, 401, 403, 404, 422]) assert.equal(fireOutcome(s, null, now).state, "falhou");
    for (const s of [502, 504, 524]) assert.equal(fireOutcome(s, null, now).state, "por_confirmar");
    const r = fireOutcome(429, 600, now);
    assert.deepEqual([r.state, r.nextTryAt], ["repetir", at("2026-12-24T08:35:00Z")]);
    assert.equal(fireOutcome(503, null, now).state, "repetir");
    const again = { lastSlot: slot, state: "repetir" as const, nextTryAt: r.nextTryAt };
    assert.equal(step(again, "2026-12-24T08:30:00Z").do, "nada");
    assert.equal(step(again, "2026-12-24T08:40:00Z").do, "lancar");
    assert.equal(step(again, "2026-12-24T10:00:00Z").do, "perdida");
  });

  it("segue a hora de Lisboa no verão", () => {
    const diaria = routineOf("diaria_cs")!;
    assert.deepEqual(nextRun(launchSchedule(diaria), at("2027-07-01T00:00:00Z"), null), at("2027-07-01T06:47:00Z"));
    assert.deepEqual(nextRun(launchSchedule(relatorio), at("2027-07-01T00:00:00Z"), null), at("2027-07-01T07:17:00Z"));
  });

  it("avisa do que falhou e do que a app nem tentou, nunca do que está parado", () => {
    const p = (o: Partial<LaunchRow>, now: string, paused = false, resumed: Date | null = null) => launchProblem(relatorio, { ...row(o), error: "Recusada." }, paused, resumed, at(now));
    assert.equal(p({}, "2026-12-24T08:40:00Z"), null);
    assert.ok(p({}, "2026-12-24T08:53:00Z"));
    assert.equal(p({}, "2026-12-24T08:53:00Z", true), null);
    assert.equal(p({}, "2026-12-24T08:53:00Z", false, at("2026-12-24T08:50:00Z")), null);
    assert.equal(p({ lastSlot: slot, state: "falhou" }, "2026-12-24T08:30:00Z")?.text, "Recusada.");
    assert.equal(p({ lastSlot: slot, state: "ok" }, "2026-12-24T09:30:00Z"), null);
  });

  it("nas mensagens da Mia lança por cada chegada nova, espera quando está parada e ao retomar ainda as trata", () => {
    const mia = routineOf("mia_mensagens")!;
    const msg = at("2026-12-24T02:10:00Z");
    const s = (o: Partial<LaunchRow>, now: string, event: Date | null, paused = false, resumedAt: Date | null = null, again = false) => launchStep(mia, row(o), paused, resumedAt, at(now), event && { at: event, again });
    assert.equal(s({}, "2026-12-24T02:11:00Z", null).do, "nada");
    assert.deepEqual(s({}, "2026-12-24T02:11:00Z", msg), { do: "lancar", slot: msg });
    assert.equal(s({ lastSlot: msg }, "2026-12-24T02:26:00Z", msg).do, "nada");
    assert.equal(s({ enabledAt: at("2026-12-24T02:10:30Z") }, "2026-12-24T02:11:00Z", msg).do, "nada");
    assert.equal(s({}, "2026-12-24T02:11:00Z", msg, true).do, "nada");
    assert.deepEqual(s({}, "2026-12-24T09:00:00Z", msg, false, at("2026-12-24T08:59:00Z")), { do: "lancar", slot: msg });
    const refused = { lastSlot: msg, state: "repetir" as const, nextTryAt: at("2026-12-24T02:30:00Z") };
    const later = at("2026-12-24T02:25:00Z");
    assert.equal(s(refused, "2026-12-24T02:26:00Z", later).do, "nada");
    assert.deepEqual(s(refused, "2026-12-24T02:31:00Z", msg), { do: "lancar", slot: msg });
    assert.deepEqual(s({ lastSlot: msg }, "2026-12-24T02:41:00Z", msg, false, null, true), { do: "lancar", slot: msg });
    assert.equal(s({ lastSlot: msg, state: "falhou" }, "2026-12-24T02:31:00Z", msg).do, "nada");
  });

  it("a hora certa do dia fica no Claude e as outras na app, sem se repetirem nem faltar nenhuma", () => {
    const day = (s: Parameters<typeof nextRun>[0]) => {
      const out: string[] = [];
      for (let d = nextRun(s, at("2026-12-24T00:00:00Z"), null); d && d < at("2026-12-25T00:00:00Z"); d = nextRun(s, d, null)) out.push(d.toISOString().slice(11, 16));
      return out;
    };
    const conditional = ROUTINES.filter((r) => r.ifWork);
    assert.equal(conditional.length, 8);
    for (const r of conditional) {
      const [app, claude] = [day(launchSchedule(r)), r.ifWork!.inClaude ? day(r.ifWork!.inClaude.schedule) : []];
      assert.deepEqual([...app, ...claude].sort(), day(r.schedule), r.key);
    }
    assert.deepEqual(day(launchSchedule(routineOf("validacao")!)), ["10:30", "16:30", "18:30"]);
    assert.deepEqual(day(routineOf("caixa_rivasylt")!.ifWork!.inClaude!.schedule), ["08:05"]);
  });

  it("só aceita o endereço de uma tarefa e uma chave do Claude", () => {
    const url = "https://api.anthropic.com/v1/claude_code/routines/trig_01EXEMPLO/fire";
    const token = `sk-ant-oat01-${"x".repeat(30)}`;
    assert.deepEqual(readLaunchKey(` ${url} `, `Bearer ${token}\n`), { url, token });
    assert.ok("error" in readLaunchKey("https://exemplo.com/v1/claude_code/routines/trig_01EXEMPLO/fire", token));
    assert.ok("error" in readLaunchKey(url, "abc"));
  });

  it("toda a tarefa que a app pode lançar tem horário e botão, e o botão já não diz que gasta uso", () => {
    const tasks = ROUTINES.filter((r) => r.claudeTask);
    assert.equal(tasks.length, 13);
    for (const r of tasks) {
      assert.ok(r.onEvent || ["horas", "hora_a_hora"].includes(launchSchedule(r).kind), r.key);
      const stop = stopOf(r, true);
      assert.ok(stop?.withAll, r.key);
      assert.match(stop.keeps, /não arranca/);
      assert.doesNotMatch(stop.keeps, /gasta algum uso/);
    }
    assert.equal(stopOf(routineOf("supply_chain")!, false), null);
    assert.equal(stopOf(routineOf("mia_mensagens")!, false), null);
  });
});
