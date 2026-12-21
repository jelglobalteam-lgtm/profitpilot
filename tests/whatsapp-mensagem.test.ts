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

describe("ponte WhatsApp: registos públicos", () => {
  it("tira números, endereços e códigos", async () => {
    // @ts-expect-error módulo JavaScript da ponte (sem tipos)
    const { limpo } = await import("../whatsapp-ponte/mensagem.mjs");
    const t = limpo("erro 351912345678@s.whatsapp.net, +351 912 345 678, código ABCD-1234, grupo 1203630@g.us");
    assert.doesNotMatch(t, /\d{5,}|ABCD|@/);
  });
  it("mantém a data quando a hora vem de uma referência guardada (Long em JSON)", () => {
    const l = linhaDaMensagem({
      key: { remoteJid: "1@g.us", id: "X", participant: "2@s.whatsapp.net" },
      message: { conversation: "ola" },
      messageTimestamp: { low: 1766266891, high: 0, unsigned: true },
    });
    assert.equal(l?.at, new Date(1766266891 * 1000).toISOString());
  });
});
