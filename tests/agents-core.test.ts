import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AGENT_SCOPES, AGENT_TOOLS, callProblem, keyWorks, toolsFor } from "@/lib/agents/core";

describe("chaves dos agentes", () => {
  it("cada chave só vê as ferramentas dos seus acessos", () => {
    for (const s of Object.keys(AGENT_SCOPES)) assert.ok(toolsFor([s]).every((t) => t.scope === s) && toolsFor([s]).length);
    assert.equal(toolsFor([]).length, 0);
    assert.equal(toolsFor(["tudo", "constructor"]).length, 0);
  });
  it("e não chama as dos outros", () => {
    assert.match(callProblem(["pesquisa"], "suggestion_check", { id: "1", result: "passa" })!, /desconhecida/);
    assert.equal(callProblem(["conferencia"], "suggestion_check", { id: "1", result: "passa" }), null);
  });
  it("campos a mais ou em falta não passam", () => {
    assert.match(callProblem(["conferencia"], "suggestion_check", { id: "1" })!, /result/);
    assert.match(callProblem(["pesquisa"], "research_context", { workspaceId: "x" })!, /workspaceId/);
  });
  it("chave anulada ou sem acessos não entra", () => {
    assert.equal(keyWorks(null), false);
    assert.equal(keyWorks({ revokedAt: new Date(), scopes: ["pesquisa"] }), false);
    assert.equal(keyWorks({ revokedAt: null, scopes: ["antigo"] }), false);
    assert.equal(keyWorks({ revokedAt: null, scopes: ["pesquisa"] }), true);
  });
  it("nenhuma ferramenta aprova, publica, apaga ou envia", () => {
    for (const t of AGENT_TOOLS) assert.doesNotMatch(t.name, /approve|publish|send|delete|graphql|order|customer/);
  });
});
