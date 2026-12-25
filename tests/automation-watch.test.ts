import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { describe, it } from "node:test";
import { markTold, noticeText, pendingNotices, updateBreakdowns, type Breakdown, type WatchState, type Watched } from "@/lib/automation-watch-core";
import { effectivePause, isLate, nextRun, outboxRoutine, routineOf } from "@/lib/automations-core";
import { RUNNING } from "@/lib/automation-pause-core";
import { ALARM_DAILY_CAP, TEAM_DAILY_CAP, canAutoSendTeam } from "@/lib/whatsapp-outbox-core";

const T0 = new Date("2026-12-24T10:00:00Z");
const min = (n: number) => new Date(T0.getTime() + n * 60_000);
const w = (key: string, state: WatchState, needsBridge = false): Watched => ({ key, label: key, state, detail: "Última vez: ontem.", needsBridge });

/** Uma verificação completa, com os avisos a seguir bem (ou não). */
function run(open: Breakdown[], seen: Watched[], at: Date, sends = true) {
  const group = seen.some((x) => x.key === "ponte" && x.state === "bem");
  let next = updateBreakdowns(open, seen, at);
  const notices = pendingNotices(next, group, at);
  if (sends) for (const n of notices) next = markTold(next, n);
  return { open: next, said: notices.map((n) => `${n.via}: ${[...n.down.map((b) => `-${b.key}`), ...n.back.map((b) => `+${b.key}`)].join(" ")}`) };
}

describe("vigia: um aviso por avaria e um quando volta", () => {
  it("rotina do Claude parada: grupo da equipa, uma vez só", () => {
    const down = [w("ponte", "bem", true), w("caixa", "parou")];
    let r = run([], down, min(0));
    assert.deepEqual(r.said, []); // confirma na verificação seguinte
    r = run(r.open, down, min(15));
    assert.deepEqual(r.said, ["grupo: -caixa"]);
    r = run(r.open, down, min(30));
    assert.deepEqual(r.said, []);
    r = run(r.open, [w("ponte", "bem", true), w("caixa", "bem")], min(45));
    assert.deepEqual(r.said, ["grupo: +caixa"]);
    assert.deepEqual(r.open, []);
  });
  it("leitura do WhatsApp parada: email, e o que depende dela não conta à parte", () => {
    const down = [w("ponte", "parou", true), w("mia", "parou", true), w("caixa", "parou")];
    let r = run([], down, min(0));
    r = run(r.open, down, min(15));
    assert.deepEqual(r.said, ["email: -ponte -caixa"]);
    r = run(r.open, [w("ponte", "bem", true), w("mia", "bem", true), w("caixa", "parou")], min(30));
    assert.deepEqual(r.said, ["email: +ponte"]);
    r = run(r.open, [w("ponte", "bem", true), w("caixa", "bem")], min(45));
    assert.deepEqual(r.said, ["grupo: +caixa"]);
  });
  it("um atraso que passa antes da segunda verificação não se diz", () => {
    const r = run([], [w("ponte", "bem", true), w("caixa", "parou")], min(0));
    assert.deepEqual(run(r.open, [w("ponte", "bem", true), w("caixa", "bem")], min(15)), { open: [], said: [] });
  });
  it("parada de propósito não é avaria nem «voltou»", () => {
    const down = [w("ponte", "bem", true), w("caixa", "parou")];
    const r = run(run([], down, min(0)).open, down, min(15));
    assert.deepEqual(run(r.open, [w("ponte", "bem", true), w("caixa", "calado")], min(30)), { open: [], said: [] });
  });
  it("um aviso que não seguiu volta a tentar-se", () => {
    const down = [w("ponte", "bem", true), w("caixa", "parou")];
    let r = run(run([], down, min(0)).open, down, min(15), false);
    r = run(r.open, down, min(30));
    assert.deepEqual(r.said, ["grupo: -caixa"]);
    const back = [w("ponte", "bem", true), w("caixa", "bem")];
    r = run(r.open, back, min(45), false);
    assert.deepEqual(run(r.open, back, min(60)).said, ["grupo: +caixa"]);
  });
  it("com o WhatsApp parado de propósito, avisa por email", () => {
    const down = [w("ponte", "calado", true), w("caixa", "parou")];
    assert.deepEqual(run(run([], down, min(0)).open, down, min(15)).said, ["email: -caixa"]);
  });
});

describe("vigia: texto, lugar no grupo e botão", () => {
  const b = (key: string, via: Breakdown["via"] = "", back = false): Breakdown => ({ key, label: `Rotina ${key}`, detail: "Última vez: ontem.", since: T0, via, back });
  it("diz o que parou, o que voltou e o que continua parado", () => {
    const t = noticeText({ via: "email", down: [b("ponte")], back: [] }, [b("caixa", "grupo")], "https://exemplo.pt/a");
    assert.equal(t.subject, "Parou: Rotina ponte");
    for (const s of ["Parou uma automação", "não saem mensagens para os grupos", "Continuam paradas, já avisadas antes:\n- Rotina caixa", "https://exemplo.pt/a"]) assert.ok(t.text.includes(s), s);
    assert.match(noticeText({ via: "grupo", down: [], back: [b("caixa", "grupo", true)] }, [], "x").text, /Voltou a correr:\n- Rotina caixa\n/);
  });
  it("um dia cheio não cala o alarme, e o alarme também tem travão", () => {
    assert.equal(canAutoSendTeam({ destino: "equipa", sentToday: TEAM_DAILY_CAP }).ok, false);
    assert.equal(canAutoSendTeam({ destino: "equipa", sentToday: 0, alarm: true }).ok, true);
    assert.equal(canAutoSendTeam({ destino: "equipa", sentToday: ALARM_DAILY_CAP, alarm: true }).ok, false);
  });
  it("tem o seu botão e o «Parar tudo» também o para", () => {
    assert.equal(outboxRoutine("equipa", "vigia"), "vigia");
    assert.equal(effectivePause("vigia", { ...RUNNING, paused: true }, RUNNING).paused, true);
  });
  it("de 15 em 15 minutos certos", () => {
    const r = routineOf("vigia")!;
    assert.equal(nextRun(r.schedule, min(3), null)?.toISOString(), min(15).toISOString());
    assert.equal(isLate(r, min(0), min(40)), false);
    assert.equal(isLate(r, min(0), min(90)), true);
  });
  it("entra desligado: o horário só se põe com o sim ao custo", () => {
    const crons = JSON.parse(readFileSync(new URL("../vercel.json", import.meta.url), "utf8")).crons as { path: string }[];
    assert.equal(crons.some((c) => c.path === "/api/cron/vigia"), false);
  });
});
