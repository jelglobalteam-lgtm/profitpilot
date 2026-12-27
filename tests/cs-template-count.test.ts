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

  it("o Chefe conferir sem mudar o texto conta como limpo", () => {
    for (const summary of [
      "Proposta conferida pelo chefe",
      "Proposta conferida pelo chefe: texto igual; acrescentada à pergunta a ligação.",
      "Conferido pelo chefe, com a conversa lida: o texto não mudou.",
      "Compensação conferida pelo chefe: 10,00 (10% de 100,00 €)",
      "Pergunta de decisão refeita pelo chefe, sem opções. O texto ao cliente não mudou.",
      "Nota do chefe (resposta aprovada, texto não alterado): falta o rastreio.",
      "Alterações validadas pelo chefe: morada igual no Shopify.",
      "Data no futuro corrigida pelo chefe: 20/12 10:00 para 09:56.",
    ]) {
      const timeline = [sent, { at: "2026-12-16T19:08:00Z", summary }];
      assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedClean", summary);
    }
  });

  it("qualquer mudança do texto pelo Chefe, ou uma nota que não se conhece, conta como editado", () => {
    for (const summary of [
      "Proposta revista pelo chefe: só a saudação.",
      "Proposta refeita pelo chefe, pela observação do Emanuel.",
      "Proposta atualizada pelo chefe: a data mudou.",
      "Saudação trocada pelo chefe.",
      "Chefe 23/12: proposta ajustada a pedido do Emanuel.",
      "Chefe: visto.",
      "Proposta conferida pelo chefe: corrigi a saudação.",
      "Proposta conferida pelo chefe e texto corrigido: faltava o nome.",
      "Proposta corrigida pelo chefe na assinatura; no resto, o texto não mudou.",
      "Proposta conferida pelo chefe: R10, pede motivo e fotografias.",
      "Proposta conferida pelo chefe: adicionei uma frase.",
      "Nota do chefe: o texto não mudou; adicionei só uma frase.",
      "Proposta conferida pelo chefe: o texto não mudou, só a saudação.",
      "Proposta conferida pelo chefe: o texto não mudou, exceto a assinatura.",
      "Proposta conferida pelo chefe: texto igual, menos a última frase.",
      "Proposta conferida pelo chefe: texto igual ao do template.",
      "Nota do chefe: o texto não mudou no essencial.",
      "Nota do chefe: removi a última frase.",
      "Nota do chefe: texto novo, mais curto.",
      "Proposta conferida pelo chefe: apaguei a última frase.",
      "Proposta conferida pelo chefe: passou a dizer 5 dias.",
      "Nota do chefe: reescrevi a segunda frase.",
      "Alteração validada pelo chefe; proposta reescrita com a data nova.",
      "Proposta reescrita pelo chefe, como pedido pelo Emanuel.",
      "Envio retido; texto corrigido pelo chefe.",
    ]) {
      const timeline = [sent, { at: "2026-12-16T19:08:00Z", summary }];
      assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedEdited", summary);
    }
  });

  it("o que o cliente escreveu sobre um chefe não é uma revisão", () => {
    const timeline = [sent, { at: "2026-12-16T19:08:00Z", role: "cliente", summary: "Quer falar com o chefe; mudou de ideias." }];
    assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedClean");
  });

  it("conferida depois de revista continua editada", () => {
    const timeline = [sent, chefe("2026-12-16T18:00:00Z"), { at: "2026-12-16T19:00:00Z", summary: "Proposta conferida pelo chefe" }];
    assert.equal(templateCountField({ decision: "aprovado", timeline }), "approvedEdited");
  });
});
