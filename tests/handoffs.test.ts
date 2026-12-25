import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_DUE_MS, parseHandoff, refKey } from "@/lib/handoffs-core";
import { emptyReport, handoffFindings, mergeReport, type HandoffFact } from "@/lib/failure-checks-core";
import { toolRunsWhilePaused } from "@/lib/automation-pause-core";

const NOW = new Date("2026-12-25T12:00:00Z");
const at = (h: number) => new Date(NOW.getTime() + h * 3_600_000);
const args = (o: Record<string, unknown> = {}) => ({ de: "supply_chain", para: "rivasylt", assunto: "#1001", pedido: "Pedir ao cliente os documentos da alfândega.", ...o });
const fact = (o: Partial<HandoffFact> = {}): HandoffFact => ({ id: "h1", from: "supply_chain", to: "rivasylt", ref: "#1001", dueAt: at(-1), seenAt: null, ...o });
const err = (o: Record<string, unknown>) => {
  const r = parseHandoff(args(o), NOW);
  return "error" in r ? r.error : null;
};

describe("recados entre agentes: criar", () => {
  it("sem prazo, dá tempo a uma rotina que só corre uma vez por dia", () => {
    const r = parseHandoff(args(), NOW);
    assert.ok(!("error" in r));
    assert.equal(r.dueAt.getTime() - NOW.getTime(), DEFAULT_DUE_MS);
  });
  it("aceita um prazo certo e recusa passado, longe demais ou texto", () => {
    assert.equal(err({ prazo: at(3).toISOString() }), null);
    for (const prazo of [at(-1).toISOString(), at(24 * 15).toISOString(), "amanhã"]) assert.match(err({ prazo }) ?? "", /prazo/);
  });
  it("só entre agentes conhecidos e nunca para si próprio", () => {
    assert.match(err({ para: "toString" }) ?? "", /'para'/);
    assert.match(err({ de: undefined }) ?? "", /'de'/);
    assert.match(err({ para: "supply_chain" }) ?? "", /outro agente/);
  });
  it("recusa pedido vazio e emails de clientes", () => {
    assert.match(err({ pedido: "ver isto" }) ?? "", /o que fazer/);
    assert.match(err({ assunto: " " }) ?? "", /assunto/);
    assert.match(err({ pedido: "Responder a cliente@exemplo.com ainda hoje" }) ?? "", /Sem emails/);
  });
  it("o mesmo assunto escrito de outra forma é o mesmo recado", () => {
    assert.equal(refKey("# 1001"), refKey("1001 "));
    assert.notEqual(refKey("#1001"), refKey("#1002"));
  });
});

describe("recados entre agentes: controlo de falhas", () => {
  it("dentro do prazo não avisa", () => assert.deepEqual(handoffFindings(fact({ dueAt: at(1) }), NOW), []));
  it("distingue o que ninguém leu do que foi lido e não se fechou", () => {
    assert.equal(handoffFindings(fact(), NOW)[0].check, "recado_por_ler");
    assert.equal(handoffFindings(fact({ seenAt: at(-5) }), NOW)[0].check, "recado_por_fechar");
    assert.match(handoffFindings(fact(), NOW)[0].ref, /#1001 \(de Supply Chain para Rotina RivaSylt\)/);
  });
  it("lido fora do prazo não conta como resolvido nem como falha nova", () => {
    const before = mergeReport(emptyReport(), handoffFindings(fact(), NOW), [], NOW);
    const after = mergeReport(before, handoffFindings(fact({ seenAt: at(1) }), at(2)), [], at(2));
    assert.equal(after.resolved.length, 0);
    assert.deepEqual(after.items.map((i) => [i.check, i.firstSeenAt]), [["recado_por_fechar", NOW]]);
  });
  it("devolvido ao Chefe com prazo novo, volta a contar como falha nova", () => {
    assert.notEqual(handoffFindings(fact(), NOW)[0].key, handoffFindings(fact({ dueAt: at(-0.5), to: "chefe" }), NOW)[0].key);
  });
  it("se os recados não se conseguirem ler, a falha não parece resolvida", () => {
    const before = mergeReport(emptyReport(), handoffFindings(fact(), NOW), [], NOW);
    const after = mergeReport(before, [], [{ source: "recados", error: "x" }], at(1));
    assert.equal(after.items.length, 1);
  });
});

it("com tudo parado, ler recados não corre: marcava como lido o que ninguém ia tratar", () => {
  for (const t of ["handoffs_pending", "handoff_send", "handoff_close"]) assert.equal(toolRunsWhilePaused(t, {}), false);
});
