import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { heldLaunchAt, miaLaunchAt, type MiaLaunchState, type MiaPending } from "@/lib/mia-launch-core";

const at = (s: string) => new Date(`2026-12-24T${s}Z`);
const msg = (seen: string, o: Partial<MiaPending> = {}): MiaPending => ({ seenAt: at(seen), kind: "texto", text: "#1001-A shipped", ...o });
const state = (o: Partial<MiaLaunchState> = {}): MiaLaunchState => ({ lastReadAt: at("02:11:00"), lastSlot: null, startedAt: null, retries: 0, resumedAt: null, ...o });

describe("lançar a tarefa das mensagens da Mia", () => {
  it("nada por tratar, nada corre", () => assert.equal(miaLaunchAt([], state(), at("02:11:05")), null));

  it("mensagens seguidas dão um só arranque, quando a Mia faz uma pausa", () => {
    const seen = [msg("02:10:00"), msg("02:10:40"), msg("02:25:20")];
    assert.equal(miaLaunchAt(seen.slice(0, 2), state(), at("02:11:05")), null);
    assert.equal(miaLaunchAt(seen, state({ lastReadAt: at("02:56:00") }), at("02:56:05")), null);
    assert.deepEqual(miaLaunchAt(seen, state({ lastReadAt: at("03:11:00") }), at("03:11:05")), { at: at("02:25:20"), again: false });
  });

  it("se ela não parar de escrever, a primeira mensagem não espera mais de hora e meia", () => {
    const seen = [msg("02:10:00"), msg("02:40:00"), msg("03:10:00"), msg("03:40:00")];
    assert.equal(miaLaunchAt(seen.slice(0, 3), state({ lastReadAt: at("03:26:00") }), at("03:26:05")), null);
    assert.deepEqual(miaLaunchAt(seen, state({ lastReadAt: at("03:41:00") }), at("03:41:05")), { at: at("03:40:00"), again: false });
    // As que tiveram arranque há pouco não contam para a espera das novas.
    const s = state({ lastReadAt: at("03:41:00"), lastSlot: at("03:10:00"), startedAt: at("03:26:00"), retries: 1 });
    assert.equal(miaLaunchAt(seen, s, at("03:47:00")), null);
  });

  it("espera pelo fim da leitura, mas não por uma que ficou ligada a conversar", () => {
    const seen = [msg("02:10:00"), msg("03:40:00")];
    const old = state({ lastReadAt: at("03:26:00") });
    assert.equal(miaLaunchAt(seen, old, at("03:40:30")), null);
    assert.deepEqual(miaLaunchAt(seen, old, at("03:45:00")), { at: at("03:40:00"), again: false });
    assert.equal(miaLaunchAt(seen, state({ lastReadAt: null }), at("03:40:30")), null);
  });

  it("uma reação sozinha não acorda ninguém; uma imagem sem legenda acorda", () => {
    assert.equal(miaLaunchAt([msg("02:10:00", { kind: "outro", text: "" })], state(), at("02:56:05")), null);
    assert.equal(miaLaunchAt([msg("02:10:00", { kind: "autocolante", text: "" })], state(), at("02:56:05")), null);
    assert.ok(miaLaunchAt([msg("02:10:00", { kind: "imagem", text: "" })], state(), at("02:56:05")));
  });

  it("não lança por cima de uma execução ainda a meio, e deixa de esperar por ela ao fim de 20 minutos", () => {
    const s = state({ lastReadAt: at("04:26:00"), lastSlot: at("04:00:00"), startedAt: at("04:12:00") });
    const both = [msg("04:00:00"), msg("04:01:00")];
    assert.equal(miaLaunchAt([msg("02:50:00"), ...both], s, at("04:31:00")), null);
    assert.equal(miaLaunchAt(both, s, at("04:31:00")), null);
    assert.deepEqual(miaLaunchAt(both, s, at("04:41:05")), { at: at("04:01:00"), again: false });
  });

  it("se a execução acabou sem gravar as mensagens, repete uma só vez, mesmo que tenham esperado pela pausa", () => {
    const s = state({ lastReadAt: at("04:11:00"), lastSlot: at("03:40:00"), startedAt: at("03:41:00") });
    const left = [msg("02:10:00"), msg("03:40:00")];
    assert.equal(miaLaunchAt(left, s, at("03:56:00")), null);
    assert.deepEqual(miaLaunchAt(left, s, at("04:11:05")), { at: at("03:40:00"), again: true });
    assert.equal(miaLaunchAt(left, { ...s, retries: 1 }, at("04:11:05")), null);
    // Uma mensagem nova volta a lançar, depois da pausa dela, e leva as que ficaram. A repetição que faltar não espera por ela.
    const more = [...left, msg("04:10:00")];
    assert.deepEqual(miaLaunchAt(more, s, at("04:11:05")), { at: at("03:40:00"), again: true });
    assert.equal(miaLaunchAt(more, { ...s, retries: 1 }, at("04:11:05")), null);
    assert.deepEqual(miaLaunchAt(more, { ...s, lastReadAt: at("04:56:00"), retries: 1 }, at("04:56:05")), { at: at("04:10:00"), again: false });
  });

  it("a repetição também trata as novas: não se lança outra por cima dela", () => {
    const s = state({ lastReadAt: at("04:26:00"), lastSlot: at("03:00:00"), startedAt: at("04:11:05"), retries: 1 });
    assert.equal(miaLaunchAt([msg("03:41:20")], s, at("04:26:05")), null);
    assert.deepEqual(miaLaunchAt([msg("03:41:20")], s, at("04:31:06")), { at: at("03:41:20"), again: false });
  });

  it("um arranque recusado não gasta a repetição nem conta como a correr", () => {
    const s = state({ lastSlot: at("02:10:00"), startedAt: null, retries: 1 });
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], s, at("02:58:30")), { at: at("02:10:00"), again: false });
  });

  it("uma paragem longa a meio não tira o direito a repetir; sem ela, ao fim de duas horas e meia já não se repete", () => {
    const s = state({ lastSlot: at("02:10:00"), startedAt: at("02:11:00") });
    assert.equal(miaLaunchAt([msg("02:10:00")], s, at("08:01:00")), null);
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], { ...s, resumedAt: at("08:00:00") }, at("08:01:00")), { at: at("02:10:00"), again: true });
  });

  it("parada a meio da repetição, ao retomar ainda se trata, uma vez", () => {
    const s = state({ lastSlot: at("02:10:00"), startedAt: at("02:41:00"), retries: 1, resumedAt: at("08:00:00") });
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], s, at("08:01:00")), { at: at("02:10:00"), again: true });
    assert.equal(miaLaunchAt([msg("02:10:00")], { ...s, startedAt: at("08:01:00"), retries: 2 }, at("08:30:00")), null);
  });

  it("uma mensagem que nunca fica gravada não repete os arranques das outras nem as segura", () => {
    const stuck = msg("00:10:00");
    const s = state({ lastReadAt: at("03:41:00"), lastSlot: at("02:10:00"), startedAt: at("02:56:00") });
    assert.equal(miaLaunchAt([stuck], s, at("03:41:05")), null);
    assert.deepEqual(miaLaunchAt([stuck, msg("02:57:00")], s, at("03:41:05")), { at: at("02:57:00"), again: false });
  });

  it("mensagens nossas seguradas: só depois de 1 h, sem outra execução a correr e sem mensagens dela por tratar", () => {
    const due = [at("02:00:00"), at("01:30:00"), at("05:00:00")];
    assert.deepEqual(heldLaunchAt(due, [], state(), at("02:11:00")), { at: at("02:00:00"), again: false, held: true });
    assert.equal(heldLaunchAt([at("05:00:00")], [], state(), at("02:11:00")), null);
    assert.equal(heldLaunchAt(due, [msg("02:10:00")], state(), at("02:11:00")), null);
    assert.ok(heldLaunchAt([at("03:00:00")], [msg("00:10:00")], state(), at("03:11:00")));
    assert.equal(heldLaunchAt(due, [], state({ startedAt: at("02:05:00"), lastSlot: at("01:00:00") }), at("02:11:00")), null);
  });
});
