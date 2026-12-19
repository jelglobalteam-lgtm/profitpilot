import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AUTONOMY_THRESHOLD, templateCountField } from "../src/lib/cs-template-count.ts";

const sent = { at: "2026-12-01T18:40:00Z", role: "nos", summary: "Resposta aprovada enviada." };
const chefe = (at: string) => ({ at, summary: "Proposta revista pelo chefe: não respondia à pergunta." });

describe("templateCountField", () => {
  it("limite de autonomia é 27", () => {
    assert.equal(AUTONOMY_THRESHOLD, 27);
  });

  it("aprovado sem rejeição nem revisão conta como limpo", () => {
    assert.equal(templateCountField({ decision: "aprovado", timeline: [sent] }), "approvedClean");
  });

  it("aprovado com edição conta como editado", () => {
    assert.equal(templateCountField({ decision: "aprovado_com_edicao" }), "approvedEdited");
  });

  it("outras decisões não contam", () => {
    assert.equal(templateCountField({ decision: "rejeitado" }), null);
    assert.equal(templateCountField({ decision: "nao_responder" }), null);
  });

  it("revisão do Chefe na proposta atual conta como editado", () => {
    const timeline = [sent, chefe("2026-12-16T19:08:00Z")];
    assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedEdited");
  });

  it("revisão do Chefe numa proposta já enviada não conta", () => {
    const timeline = [chefe("2026-12-01T10:00:00Z"), sent];
    assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedClean");
  });

  it("rejeição depois do último envio conta como editado", () => {
    assert.equal(
      templateCountField({ decision: "aprovado", timeline: [sent], rejectedAt: ["2026-12-10T09:00:00Z"] }),
      "approvedEdited",
    );
  });

  it("rejeição antes do último envio não conta", () => {
    assert.equal(
      templateCountField({ decision: "aprovado", timeline: [sent], rejectedAt: ["2026-11-30T09:00:00Z"] }),
      "approvedClean",
    );
  });

  it("o envio pela ligação de email também marca o início da proposta", () => {
    assert.equal(
      templateCountField({
        decision: "aprovado",
        timeline: [chefe("2026-12-17T10:00:00Z")],
        sendState: { stage: "enviado", at: "2026-12-18T15:57:00Z" },
        rejectedAt: ["2026-12-17T11:00:00Z"],
      }),
      "approvedClean",
    );
  });

  it("revisão do Chefe sem data conta como editado", () => {
    assert.equal(
      templateCountField({ decision: "aprovado", timeline: [sent, { summary: "Corrigido pelo chefe." }] }),
      "approvedEdited",
    );
  });
});
