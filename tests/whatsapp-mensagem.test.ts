import { describe, it } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error módulo JavaScript da ponte (sem tipos)
import { linhaDaMensagem } from "../whatsapp-ponte/mensagem.mjs";

const base = { key: { remoteJid: "123@g.us", id: "M1", fromMe: false, participant: "999@lid", participantAlt: "351900000000@s.whatsapp.net" }, pushName: "Ana", messageTimestamp: 1_800_000_000 };

describe("ponte WhatsApp: mensagem para linha", () => {
  it("texto de grupo com remetente", () => {
    const l = linhaDaMensagem({ ...base, message: { conversation: "Olá" } });
    assert.equal(l.text, "Olá");
    assert.equal(l.isGroup, true);
    assert.equal(l.senderJid, "351900000000@s.whatsapp.net");
    assert.equal(l.kind, "texto");
    assert.equal(l.at, new Date(1_800_000_000_000).toISOString());
  });
  it("documento dentro de invólucros", () => {
    const l = linhaDaMensagem({
      ...base,
      message: { ephemeralMessage: { message: { documentWithCaptionMessage: { message: { documentMessage: { fileName: "fatura.pdf", caption: "Fatura", mimetype: "application/pdf" } } } } } },
    });
    assert.equal(l.kind, "documento");
    assert.equal(l.fileName, "fatura.pdf");
    assert.equal(l.text, "Fatura");
  });
  it("ignora estados, reações e mensagens de protocolo", () => {
    assert.equal(linhaDaMensagem({ ...base, key: { ...base.key, remoteJid: "status@broadcast" }, message: { conversation: "x" } }), null);
    assert.equal(linhaDaMensagem({ ...base, message: { reactionMessage: { text: "+" } } }), null);
    assert.equal(linhaDaMensagem({ ...base, message: { protocolMessage: {} } }), null);
    assert.equal(linhaDaMensagem({ ...base, message: null }), null);
  });
  it("mensagem enviada pelo próprio número", () => {
    const l = linhaDaMensagem({ ...base, key: { ...base.key, fromMe: true }, message: { extendedTextMessage: { text: "ok" } } });
    assert.equal(l.fromMe, true);
    assert.equal(l.senderJid, "eu");
  });
});
