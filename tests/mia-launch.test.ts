import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { heldLaunchAt, miaLaunchAt, miaNight, type MiaLaunchState, type MiaPending } from "@/lib/mia-launch-core";

const at = (s: string) => new Date(`2026-12-24T${s}Z`);
const msg = (seen: string, o: Partial<MiaPending> = {}): MiaPending => ({ seenAt: at(seen), kind: "texto", text: "#1001-A shipped", ...o });
const state = (o: Partial<MiaLaunchState> = {}): MiaLaunchState => ({ lastReadAt: at("10:11:00"), lastSlot: null, startedAt: null, retries: 0, resumedAt: null, ...o });

describe("lançar a tarefa das mensagens da Mia", () => {
  it("nada por tratar, nada corre", () => assert.equal(miaLaunchAt([], state(), at("10:11:05")), null));

  it("mensagens seguidas dão um só arranque, quando a Mia faz uma pausa", () => {
    const seen = [msg("10:10:00"), msg("10:10:40"), msg("10:25:20")];
    assert.equal(miaLaunchAt(seen.slice(0, 2), state(), at("10:11:05")), null);
    assert.equal(miaLaunchAt(seen, state({ lastReadAt: at("10:56:00") }), at("10:56:05")), null);
    assert.deepEqual(miaLaunchAt(seen, state({ lastReadAt: at("11:11:00") }), at("11:11:05")), { at: at("10:25:20"), again: false });
  });

  it("se ela não parar de escrever, a primeira mensagem não espera mais de hora e meia", () => {
    const seen = [msg("10:10:00"), msg("10:40:00"), msg("11:10:00"), msg("11:40:00")];
    assert.equal(miaLaunchAt(seen.slice(0, 3), state({ lastReadAt: at("11:26:00") }), at("11:26:05")), null);
    assert.deepEqual(miaLaunchAt(seen, state({ lastReadAt: at("11:41:00") }), at("11:41:05")), { at: at("11:40:00"), again: false });
    // As que tiveram arranque há pouco não contam para a espera das novas.
    const s = state({ lastReadAt: at("11:41:00"), lastSlot: at("11:10:00"), startedAt: at("11:26:00"), retries: 1 });
    assert.equal(miaLaunchAt(seen, s, at("11:47:00")), null);
  });

  it("espera pelo fim da leitura, mas não por uma que ficou ligada a conversar", () => {
    const seen = [msg("10:10:00"), msg("11:40:00")];
    const old = state({ lastReadAt: at("11:26:00") });
    assert.equal(miaLaunchAt(seen, old, at("11:40:30")), null);
    assert.deepEqual(miaLaunchAt(seen, old, at("11:45:00")), { at: at("11:40:00"), again: false });
    assert.equal(miaLaunchAt(seen, state({ lastReadAt: null }), at("11:40:30")), null);
  });

  it("uma reação sozinha não acorda ninguém; uma imagem sem legenda acorda", () => {
    assert.equal(miaLaunchAt([msg("10:10:00", { kind: "outro", text: "" })], state(), at("10:56:05")), null);
    assert.equal(miaLaunchAt([msg("10:10:00", { kind: "autocolante", text: "" })], state(), at("10:56:05")), null);
    assert.ok(miaLaunchAt([msg("10:10:00", { kind: "imagem", text: "" })], state(), at("10:56:05")));
  });

  it("não lança por cima de uma execução ainda a meio, e deixa de esperar por ela ao fim de 20 minutos", () => {
    const s = state({ lastReadAt: at("12:26:00"), lastSlot: at("12:00:00"), startedAt: at("12:12:00") });
    const both = [msg("12:00:00"), msg("12:01:00")];
    assert.equal(miaLaunchAt([msg("10:50:00"), ...both], s, at("12:31:00")), null);
    assert.equal(miaLaunchAt(both, s, at("12:31:00")), null);
    assert.deepEqual(miaLaunchAt(both, s, at("12:41:05")), { at: at("12:01:00"), again: false });
  });

  it("se a execução acabou sem gravar as mensagens, repete uma só vez, mesmo que tenham esperado pela pausa", () => {
    const s = state({ lastReadAt: at("12:11:00"), lastSlot: at("11:40:00"), startedAt: at("11:41:00") });
    const left = [msg("10:10:00"), msg("11:40:00")];
    assert.equal(miaLaunchAt(left, s, at("11:56:00")), null);
    assert.deepEqual(miaLaunchAt(left, s, at("12:11:05")), { at: at("11:40:00"), again: true });
    assert.equal(miaLaunchAt(left, { ...s, retries: 1 }, at("12:11:05")), null);
    // Uma mensagem nova volta a lançar, depois da pausa dela, e leva as que ficaram. A repetição que faltar não espera por ela.
    const more = [...left, msg("12:10:00")];
    assert.deepEqual(miaLaunchAt(more, s, at("12:11:05")), { at: at("11:40:00"), again: true });
    assert.equal(miaLaunchAt(more, { ...s, retries: 1 }, at("12:11:05")), null);
    assert.deepEqual(miaLaunchAt(more, { ...s, lastReadAt: at("12:56:00"), retries: 1 }, at("12:56:05")), { at: at("12:10:00"), again: false });
  });

  it("a repetição também trata as novas: não se lança outra por cima dela", () => {
    const s = state({ lastReadAt: at("12:26:00"), lastSlot: at("11:00:00"), startedAt: at("12:11:05"), retries: 1 });
    assert.equal(miaLaunchAt([msg("11:41:20")], s, at("12:26:05")), null);
    assert.deepEqual(miaLaunchAt([msg("11:41:20")], s, at("12:31:06")), { at: at("11:41:20"), again: false });
  });

  it("um arranque recusado não gasta a repetição nem conta como a correr", () => {
    const s = state({ lastSlot: at("10:10:00"), startedAt: null, retries: 1 });
    assert.deepEqual(miaLaunchAt([msg("10:10:00")], s, at("10:58:30")), { at: at("10:10:00"), again: false });
  });

  it("uma paragem longa a meio não tira o direito a repetir; sem ela, ao fim de duas horas e meia já não se repete", () => {
    const s = state({ lastSlot: at("10:10:00"), startedAt: at("10:11:00") });
    assert.equal(miaLaunchAt([msg("10:10:00")], s, at("16:01:00")), null);
    assert.deepEqual(miaLaunchAt([msg("10:10:00")], { ...s, resumedAt: at("16:00:00") }, at("16:01:00")), { at: at("10:10:00"), again: true });
  });

  it("parada a meio da repetição, ao retomar ainda se trata, uma vez", () => {
    const s = state({ lastSlot: at("10:10:00"), startedAt: at("10:41:00"), retries: 1, resumedAt: at("16:00:00") });
    assert.deepEqual(miaLaunchAt([msg("10:10:00")], s, at("16:01:00")), { at: at("10:10:00"), again: true });
    assert.equal(miaLaunchAt([msg("10:10:00")], { ...s, startedAt: at("16:01:00"), retries: 2 }, at("16:30:00")), null);
  });

  it("uma mensagem que nunca fica gravada não repete os arranques das outras nem as segura", () => {
    const stuck = msg("08:10:00");
    const s = state({ lastReadAt: at("11:41:00"), lastSlot: at("10:10:00"), startedAt: at("10:56:00") });
    assert.equal(miaLaunchAt([stuck], s, at("11:41:05")), null);
    assert.deepEqual(miaLaunchAt([stuck, msg("10:57:00")], s, at("11:41:05")), { at: at("10:57:00"), again: false });
  });

  describe("de noite", () => {
    const on = (d: string) => new Date(`2026-12-${d}:00Z`);
    const seen = (d: string): MiaPending => ({ seenAt: on(d), kind: "texto", text: "#1001-A shipped" });
    const s = (o: Partial<MiaLaunchState> = {}) => state({ lastReadAt: on("25T07:01"), ...o });
    const night = [seen("25T01:42"), seen("25T03:42")];

    it("o que chega entre as 23:00 e as 7:00 trata-se de uma só vez às 7:00", () => {
      for (const t of ["25T04:30", "25T06:59"]) assert.equal(miaLaunchAt(night, s(), on(t)), null);
      assert.deepEqual(miaLaunchAt(night, s(), on("25T07:01")), { at: on("25T03:42"), again: false });
      assert.equal(miaLaunchAt([seen("24T22:30")], s(), on("24T23:15")), null);
      assert.ok(miaLaunchAt([seen("24T22:10")], s(), on("24T22:55")));
    });

    it("a das 7:00 repete uma vez se falhar, e não se lança outra por cima dela", () => {
      const ran = s({ lastSlot: on("25T03:42"), startedAt: on("25T07:01") });
      assert.equal(miaLaunchAt([...night, seen("25T07:02")], ran, on("25T07:16")), null);
      assert.deepEqual(miaLaunchAt(night, ran, on("25T07:31")), { at: on("25T03:42"), again: true });
      assert.equal(miaLaunchAt(night, { ...ran, retries: 1 }, on("25T08:01")), null);
    });

    it("mensagens nossas seguradas e recados também esperam pela manhã", () => {
      assert.equal(heldLaunchAt([on("25T02:00")], [], s(), on("25T03:00")), null);
      assert.ok(heldLaunchAt([on("25T02:00")], [], s(), on("25T07:01")));
      assert.equal(heldLaunchAt([on("25T02:00")], night, s(), on("25T07:01")), null);
    });

    it("segue a hora de Lisboa no verão", () => {
      assert.equal(miaNight(new Date("2026-07-10T22:30:00Z")), true);
      assert.equal(miaNight(new Date("2026-07-10T06:00:00Z")), false);
      assert.equal(miaNight(new Date("2026-07-10T05:59:00Z")), true);
    });
  });

  it("mensagens nossas seguradas: só depois de 1 h, sem outra execução a correr e sem mensagens dela por tratar", () => {
    const due = [at("10:00:00"), at("09:30:00"), at("13:00:00")];
    assert.deepEqual(heldLaunchAt(due, [], state(), at("10:11:00")), { at: at("10:00:00"), again: false, held: true });
    assert.equal(heldLaunchAt([at("13:00:00")], [], state(), at("10:11:00")), null);
    assert.equal(heldLaunchAt(due, [msg("10:10:00")], state(), at("10:11:00")), null);
    assert.ok(heldLaunchAt([at("11:00:00")], [msg("08:10:00")], state(), at("11:11:00")));
    assert.equal(heldLaunchAt(due, [], state({ startedAt: at("10:05:00"), lastSlot: at("09:00:00") }), at("10:11:00")), null);
  });
});
