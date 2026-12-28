import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { answersAbout, checkVerdict, holdsSends, lateMessages, onlyWaitForRules, searchTerms, waitsForRules, uncheckedMessages, type MiaMessage } from "@/lib/mia-rules-core";
import { CHECK_IDS, ruleFindings } from "@/lib/failure-checks-core";
import { toolRunsWhilePaused } from "@/lib/automation-pause-core";

// Dados inventados, com a forma dos reais.
const at = (h: number) => new Date(Date.UTC(2026, 0, 10, 0) + h * 3_600_000);
const msg = (id: string, h: number, over: Partial<MiaMessage> = {}): MiaMessage => ({ msgId: id, at: at(h), seenAt: at(h), kind: "texto", text: "ok", ...over });

describe("mensagens da Mia por comparar", () => {
  it("três mensagens no mesmo segundo contam uma a uma", () => {
    assert.deepEqual(uncheckedMessages([msg("a", 1), msg("b", 1), msg("c", 1)], ["b"]).map((m) => m.msgId), ["a", "c"]);
  });

  it("uma imagem sem texto também conta", () => {
    assert.equal(uncheckedMessages([msg("a", 1, { kind: "imagem", text: "" })], []).length, 1);
  });

  it("só é atraso ao fim de 5 h, contadas de quando a app recebeu", () => {
    const rows = [msg("a", 9), msg("b", 9, { seenAt: at(13) }), msg("c", 10, { seenAt: null })];
    assert.deepEqual(lateMessages(rows, at(14)).map((m) => m.msgId), []);
    assert.deepEqual(lateMessages(rows, at(15.5)).map((m) => m.msgId), ["a", "c"]);
  });

  it("a noite não conta, porque ninguém compara das 22:00 às 8:00 de Lisboa", () => {
    // Escrita às 2:00, às 7:59 e às 21:00: só passam as 5 h depois das 13:00 (a das 21:00, depois das 12:00 do dia seguinte).
    assert.deepEqual(lateMessages([msg("a", 2)], at(13)), []);
    assert.equal(lateMessages([msg("a", 2)], at(13.1)).length, 1);
    assert.deepEqual(lateMessages([msg("b", 21)], at(24 + 12)), []);
    assert.equal(lateMessages([msg("b", 21)], at(24 + 12.1)).length, 1);
    // No verão são 8:00 em Lisboa às 7:00 UTC.
    const july = (h: number) => new Date(Date.UTC(2026, 6, 10, 0) + h * 3_600_000);
    assert.equal(lateMessages([msg("c", 0, { at: july(2), seenAt: july(2) })], july(12.1)).length, 1);
  });

  it("entre duas leituras da RivaSylt, e de noite, uma mensagem não chega a atrasada", () => {
    // Chega logo depois de uma leitura e só é comparada na seguinte, que pode demorar 45 minutos.
    for (const [seen, compared] of [[8.2, 10.8], [10.2, 14.8], [14.2, 18.8], [18.2, 22.8], [22.2, 24 + 8.8]])
      assert.deepEqual(lateMessages([msg("a", seen)], at(compared)), [], `${seen}`);
    // Se a leitura das 14:05 falhar, passa a atrasada.
    assert.equal(lateMessages([msg("a", 10.2)], at(15.5)).length, 1);
  });

  it("uma mensagem aprovada nunca espera mais de 2 h", () => {
    assert.ok(waitsForRules(at(10), at(11.9)));
    assert.ok(!waitsForRules(at(10), at(12)));
    assert.ok(!waitsForRules(null, at(12)));
  });

  it("a revisão do pedido e a comparação com as regras correm ao mesmo tempo e não se somam", () => {
    const o = { key: "f:a", approvedAt: at(10) };
    // Em revisão: essa espera não tem prazo, por isso não se diz que segue em 2 horas.
    assert.deepEqual(onlyWaitForRules([o], new Set(["f:a"]), at(11)), []);
    // Revista uma hora depois do sim: só falta o resto das 2 horas, contadas desde a aprovação.
    assert.deepEqual(onlyWaitForRules([o], new Set(), at(11)), [o]);
    // Revista mais tarde do que isso: segue logo.
    assert.deepEqual(onlyWaitForRules([o], new Set(), at(12)), []);
  });

  it("só segura os envios depois de a comparação ter começado a ser gravada", () => {
    assert.equal(holdsSends([msg("a", 1)], false), false);
    assert.equal(holdsSends([msg("a", 1)], true), true);
    assert.equal(holdsSends([], true), false);
  });
});

describe("gravar a comparação", () => {
  it("uma regra precisa do resultado, da nossa frase e do sítio onde está", () => {
    assert.ok(!checkVerdict({ msgId: "a", kind: "regra" }).ok);
    assert.ok(!checkVerdict({ msgId: "a", kind: "regra", compared: "contradiz", ours: "Frase." }).ok);
    assert.ok(checkVerdict({ msgId: "a", kind: "regra", compared: "contradiz", ours: "Frase.", source: "ficheiro X" }).ok);
    assert.ok(checkVerdict({ msgId: "a", kind: "regra", compared: "completa" }).ok);
  });

  it("um caso com comparação é uma regra mal classificada", () => {
    assert.ok(!checkVerdict({ msgId: "a", kind: "caso", compared: "contradiz" }).ok);
    assert.ok(checkVerdict({ msgId: "a", kind: "nada", compared: "" }).ok);
    assert.ok(!checkVerdict({ msgId: "a", kind: "outra" }).ok);
  });
});

describe("o que ela já respondeu", () => {
  const history = [
    { at: at(1), text: "You can CANCEL the order yourself" },
    { at: at(900), text: "No, we cancel it for you" },
    { at: at(900), text: "No,  we cancel it for you" },
    { at: at(3), text: "The parcel is on the way" },
  ];
  it("sem limite de dias, a mais recente primeiro e sem repetidas", () => {
    const r = answersAbout(history, ["cancel"], 10);
    assert.equal(r.total, 2);
    assert.deepEqual(r.found.map((m) => m.at.getTime()), [at(900).getTime(), at(1).getTime()]);
  });
  it("diz quantas há mesmo quando não cabem, e sem termos não devolve tudo", () => {
    assert.deepEqual([answersAbout(history, ["cancel"], 1).total, answersAbout(history, ["cancel"], 1).found.length], [2, 1]);
    assert.equal(answersAbout(history, ["", " "], 10).total, 0);
    assert.deepEqual(searchTerms(["", "a", " Swap "]), ["swap"]);
  });
  it("apóstrofos e mudanças de linha não escondem uma resposta", () => {
    assert.equal(answersAbout([{ at: at(1), text: "We don\u2019t\nrefund this" }], ["don't refund"], 10).total, 1);
  });
});

describe("controlo de falhas", () => {
  it("a contradição vem à cabeça e à parte; as atrasadas são uma só falha com a data da mais antiga", () => {
    const f = ruleFindings({ late: [msg("a", 1), msg("b", 2)], contradictions: [{ msgId: "x", at: at(0), source: "ficheiro X" }] });
    assert.deepEqual(f.map((i) => i.check), ["mia_contradiz", "mia_por_comparar"]);
    assert.equal(f[1].ref, "2 mensagens");
    assert.equal(f[1].since?.getTime(), at(1).getTime());
    assert.equal(CHECK_IDS[0], "mia_contradiz");
    assert.deepEqual(ruleFindings({ late: [], contradictions: [] }), []);
  });

  it("com tudo parado lê-se, mas não se grava", () => {
    assert.ok(toolRunsWhilePaused("whatsapp_mia_rules_pending"));
    assert.ok(toolRunsWhilePaused("whatsapp_mia_answers"));
    assert.ok(!toolRunsWhilePaused("whatsapp_mia_rules_save"));
  });
});
