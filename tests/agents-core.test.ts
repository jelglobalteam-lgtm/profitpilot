import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AGENT_SCOPES, AGENT_TOOLS, ASSISTANTS, assignmentOf, callProblem, canDo, keyWorks, tasksOf, toolsFor, type Assistant } from "@/lib/agents/core";

describe("chaves dos agentes", () => {
  it("cada chave só vê as ferramentas dos seus acessos", () => {
    for (const s of Object.keys(AGENT_SCOPES)) assert.ok(toolsFor([s]).every((t) => t.scope === s) && toolsFor([s]).length);
    assert.equal(toolsFor([]).length, 0);
    assert.equal(toolsFor(["tudo", "constructor"]).length, 0);
  });
  it("e não chama as dos outros", () => {
    assert.match(callProblem(["pesquisa"], "suggestion_check", { id: "1", result: "passa" })!, /não está entregue/);
    assert.match(callProblem(["pesquisa"], "inventada", {})!, /desconhecida/);
    assert.equal(callProblem(["conferencia"], "suggestion_check", { id: "1", result: "passa" }), null);
  });
  it("campos a mais ou em falta não passam", () => {
    assert.match(callProblem(["conferencia"], "suggestion_check", { id: "1" })!, /result/);
    assert.match(callProblem(["pesquisa"], "research_context", { workspaceId: "x" })!, /workspaceId/);
  });
  it("chave anulada ou de um assistente que não existe não entra", () => {
    assert.equal(keyWorks(null), false);
    assert.equal(keyWorks({ revokedAt: new Date(), assistant: "codex" }), false);
    assert.equal(keyWorks({ revokedAt: null, assistant: "constructor" }), false);
    assert.equal(keyWorks({ revokedAt: null, assistant: "codex" }), true);
  });
  it("cada tarefa tem um só assistente, que se pode mudar", () => {
    const who = assignmentOf({ textos: "codex", conferencia: "" });
    assert.deepEqual([who.criativos, who.textos, who.conferencia, who.pesquisa], ["codex", "codex", "", "claude"]);
    assert.deepEqual(tasksOf("codex", who), ["criativos", "textos"]);
    assert.deepEqual(tasksOf("gemini", who), []);
    const all = (Object.keys(ASSISTANTS) as Assistant[]).flatMap((a) => tasksOf(a, assignmentOf(null)));
    assert.deepEqual(all.sort(), Object.keys(AGENT_SCOPES).sort());
  });
  it("o Claude não fica com os criativos e uma escolha estragada volta à de origem", () => {
    assert.equal(canDo("claude", "criativos"), false);
    assert.equal(assignmentOf({ criativos: "claude" }).criativos, "codex");
    assert.equal(assignmentOf({ pesquisa: "toString" }).pesquisa, "claude");
    assert.equal(assignmentOf(Object.create({ pesquisa: "gemini" })).pesquisa, "claude");
  });
  it("nenhuma ferramenta aprova, publica, apaga ou envia", () => {
    for (const t of AGENT_TOOLS) assert.doesNotMatch(t.name, /approve|publish|send|delete|graphql|order|customer/);
  });
});
