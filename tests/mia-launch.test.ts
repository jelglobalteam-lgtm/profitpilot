import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { miaLaunchAt, type MiaLaunchState, type MiaPending } from "@/lib/mia-launch-core";

const at = (s: string) => new Date(`2026-12-24T${s}Z`);
const msg = (seen: string, o: Partial<MiaPending> = {}): MiaPending => ({ seenAt: at(seen), kind: "texto", text: "#1001-A shipped", ...o });
const state = (o: Partial<MiaLaunchState> = {}): MiaLaunchState => ({ lastReadAt: at("02:11:00"), lastSlot: null, startedAt: null, retries: 0, resumedAt: null, ...o });

describe("lançar a tarefa das mensagens da Mia", () => {
  it("nada por tratar, nada corre", () => assert.equal(miaLaunchAt([], state(), at("02:11:05")), null));

  it("várias mensagens da mesma leitura dão um só arranque, pela mais recente", () => {
    const slot = miaLaunchAt([msg("02:10:00"), msg("02:10:40"), msg("02:10:20")], state(), at("02:11:05"));
    assert.deepEqual(slot, { at: at("02:10:40"), again: false });
  });

  it("espera pelo fim da leitura, mas não por uma que ficou ligada a conversar", () => {
    const old = state({ lastReadAt: at("01:56:00") });
    assert.equal(miaLaunchAt([msg("02:10:00")], old, at("02:10:30")), null);
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], old, at("02:15:00")), { at: at("02:10:00"), again: false });
    assert.equal(miaLaunchAt([msg("02:10:00")], state({ lastReadAt: null }), at("02:10:30")), null);
  });

  it("uma reação sozinha não acorda ninguém; uma imagem sem legenda acorda", () => {
    assert.equal(miaLaunchAt([msg("02:10:00", { kind: "outro", text: "" })], state(), at("02:11:05")), null);
    assert.equal(miaLaunchAt([msg("02:10:00", { kind: "autocolante", text: "" })], state(), at("02:11:05")), null);
    assert.ok(miaLaunchAt([msg("02:10:00", { kind: "imagem", text: "" })], state(), at("02:11:05")));
  });

  it("não lança por cima de uma execução ainda a meio, e deixa de esperar por ela ao fim de 20 minutos", () => {
    const s = state({ lastReadAt: at("02:26:00"), lastSlot: at("02:10:00"), startedAt: at("02:11:00") });
    const both = [msg("02:10:00"), msg("02:25:30")];
    assert.equal(miaLaunchAt(both, s, at("02:26:05")), null);
    // A anterior já gravou as dela: segue logo.
    assert.deepEqual(miaLaunchAt(both.slice(1), s, at("02:26:05")), { at: at("02:25:30"), again: false });
    assert.deepEqual(miaLaunchAt(both, s, at("02:31:00")), { at: at("02:25:30"), again: false });
  });

  it("se a execução acabou sem gravar as mensagens, repete uma só vez", () => {
    const s = state({ lastReadAt: at("02:41:00"), lastSlot: at("02:10:00"), startedAt: at("02:11:00") });
    const left = [msg("02:10:00")];
    assert.equal(miaLaunchAt(left, s, at("02:26:00")), null);
    assert.deepEqual(miaLaunchAt(left, s, at("02:41:05")), { at: at("02:10:00"), again: true });
    assert.equal(miaLaunchAt(left, { ...s, retries: 1 }, at("02:41:05")), null);
    // Uma mensagem nova volta a lançar e leva as que ficaram.
    assert.deepEqual(miaLaunchAt([...left, msg("02:40:00")], { ...s, retries: 1 }, at("02:41:05")), { at: at("02:40:00"), again: false });
  });

  it("um arranque recusado não gasta a repetição nem conta como a correr", () => {
    const s = state({ lastSlot: at("02:10:00"), startedAt: null, retries: 1 });
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], s, at("02:12:30")), { at: at("02:10:00"), again: false });
  });

  it("uma paragem longa a meio não tira o direito a repetir; sem ela, ao fim de duas horas já não se repete", () => {
    const s = state({ lastSlot: at("02:10:00"), startedAt: at("02:11:00") });
    assert.equal(miaLaunchAt([msg("02:10:00")], s, at("08:01:00")), null);
    assert.deepEqual(miaLaunchAt([msg("02:10:00")], { ...s, resumedAt: at("08:00:00") }, at("08:01:00")), { at: at("02:10:00"), again: true });
  });
});
