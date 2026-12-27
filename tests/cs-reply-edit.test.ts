import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { STALE_PT, ptAfterEdit, replyChange, replyRecord } from "../src/lib/cs-reply-edit.ts";

const before =
  "Gentile Sig. Rossi,\n\nil codice di tracciamento è ABC123. La spedizione è registrata, ma non mostra ancora movimenti.\n\nIl costo è di 8.50 €. Cordiali saluti,\nServizio Clienti";
const after = "Gentile Sig. Rossi,\n\nil codice di tracciamento è ABC123.\n\nIl costo è di 8.50 €. Cordiali saluti,\nServizio Clienti";

describe("replyChange", () => {
  it("diz a frase que saiu, sem partir abreviaturas nem números", () => {
    assert.deepEqual(replyChange(before, after), {
      removed: ["La spedizione è registrata, ma non mostra ancora movimenti."],
      added: [],
    });
  });

  it("uma frase reescrita aparece nos dois lados", () => {
    assert.deepEqual(replyChange("Vamos verificar depressa. Obrigado.", "Vamos verificar assim que possível. Obrigado."), {
      removed: ["Vamos verificar depressa."],
      added: ["Vamos verificar assim que possível."],
    });
  });

  it("mudar só espaços e linhas não é mudança", () => {
    assert.deepEqual(replyChange("Bom dia.\n\nObrigado pela mensagem.", "Bom dia.\nObrigado  pela mensagem. "), { removed: [], added: [] });
  });

  it("tirar uma de duas frases iguais conta", () => {
    assert.deepEqual(replyChange("Obrigado.\nObrigado.", "Obrigado.").removed, ["Obrigado."]);
  });
});

describe("replyRecord", () => {
  it("na edição guarda o antes, a tradução, o depois e o que mudou", () => {
    const r = replyRecord("aprovado_com_edicao", before, "tradução", after);
    assert.equal(r?.replyBefore, before);
    assert.equal(r?.replyPtBefore, "tradução");
    assert.equal(r?.replyAfter, after);
    assert.equal(r?.removed.length, 1);
  });

  it("na rejeição guarda o texto rejeitado, que a rotina depois substitui", () => {
    assert.deepEqual(replyRecord("rejeitado", before, "tradução", undefined), {
      replyBefore: before,
      replyPtBefore: "tradução",
      replyAfter: "",
      removed: [],
      added: [],
    });
  });

  it("não guarda nada numa aprovação simples nem numa rejeição sem texto", () => {
    assert.equal(replyRecord("aprovado", before, "", undefined), null);
    assert.equal(replyRecord("nao_responder", before, "", undefined), null);
    assert.equal(replyRecord("rejeitado", " ", "", undefined), null);
  });
});

describe("ptAfterEdit", () => {
  it("avisa que a tradução é a do texto anterior, uma só vez", () => {
    const once = ptAfterEdit("Caro cliente", before, after);
    assert.equal(once, `${STALE_PT}\n\nCaro cliente`);
    assert.equal(ptAfterEdit(once, after, before), once);
  });

  it("não mexe sem tradução nem sem mudança", () => {
    assert.equal(ptAfterEdit("", before, after), "");
    assert.equal(ptAfterEdit("Caro cliente", before, before), "Caro cliente");
  });
});
