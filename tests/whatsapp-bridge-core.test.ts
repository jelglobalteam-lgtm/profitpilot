import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  bridgeRequest,
  bridgeStatus,
  formatPairingCode,
  modeAfterRun,
  normalizePhone,
  pairingCodeVisible,
  readingStopped,
  startMode,
} from "@/lib/whatsapp-bridge-core";

const now = new Date("2026-12-20T18:00:00Z");
const ago = (min: number) => new Date(now.getTime() - min * 60_000);

describe("ponte WhatsApp: regras", () => {
  it("normaliza o número", () => {
    assert.equal(normalizePhone("+351 912 345 678"), "351912345678");
    assert.equal(normalizePhone("00351912345678"), "351912345678");
    assert.equal(normalizePhone("123"), null);
    assert.equal(normalizePhone("963 791 000"), "351963791000");
    assert.equal(normalizePhone("12345678"), null);
  });
  it("aceita o pedido das mensagens aprovadas depois de os grupos estarem lidos", () => {
    assert.ok(bridgeRequest.safeParse({ acao: "enviar_lidas" }).success);
  });
  it("modo de arranque", () => {
    assert.equal(startMode(null, now), "parado");
    assert.equal(startMode({ mode: "ligar", pairingRequestedAt: ago(30) }, now), "ligar");
    assert.equal(startMode({ mode: "ligar", pairingRequestedAt: ago(200) }, now), "parado");
    assert.equal(startMode({ mode: "ler", authState: "x" }, now), "ler");
    assert.equal(startMode({ mode: "ler", authState: "" }, now), "parado");
  });
  it("modo depois de cada resultado", () => {
    assert.equal(modeAfterRun("ligar", "ligado"), "ler");
    assert.equal(modeAfterRun("ligar", "por_ligar"), "ligar");
    assert.equal(modeAfterRun("ler", "desligado"), "parado");
    assert.equal(modeAfterRun("ler", "erro"), "ler");
  });
  it("estado mostrado", () => {
    assert.equal(bridgeStatus({ mode: "ler", authState: "x", lastRunAt: ago(10), lastResult: "lido" }, now), "ligado");
    assert.equal(bridgeStatus({ mode: "ler", authState: "x", lastRunAt: ago(90), lastResult: "lido" }, now), "parado_sem_noticias");
    assert.equal(bridgeStatus({ mode: "ler", authState: "x", lastRunAt: ago(10), lastResult: "erro" }, now), "erro");
    assert.equal(bridgeStatus({ mode: "ligar", pairingRequestedAt: ago(5) }, now), "a_ligar");
  });
  it("código de ligação só enquanto vale", () => {
    assert.equal(pairingCodeVisible({ pairingCode: "ABCD1234", pairingCodeAt: ago(1) }, now), "ABCD1234");
    assert.equal(pairingCodeVisible({ pairingCode: "ABCD1234", pairingCodeAt: ago(5) }, now), null);
    assert.equal(formatPairingCode("abcd1234"), "ABCD-1234");
  });
  it("valida os pedidos da ponte", () => {
    assert.equal(bridgeRequest.safeParse({ acao: "inicio" }).success, true);
    assert.equal(bridgeRequest.safeParse({ acao: "codigo", codigo: "ABCD1234" }).success, true);
    assert.equal(bridgeRequest.safeParse({ acao: "codigo", codigo: "<script>" }).success, false);
    assert.equal(bridgeRequest.safeParse({ acao: "fim", resultado: "apagar" }).success, false);
    const msg = {
      chatJid: "1@g.us", msgId: "A", isGroup: true, fromMe: false, senderJid: "", senderName: "",
      at: new Date().toISOString(), kind: "imagem", text: "", fileName: "", mimetype: "image/jpeg",
    };
    // imagem com referência ao anexo, texto lido por OCR numa parte de um zip grande
    assert.equal(
      bridgeRequest.safeParse({ acao: "documento", mensagem: { ...msg, media: "H4sI" }, parte: "x.jpg.ocr.txt", indice: 900, total: 1000, base64: "ICAK" }).success,
      true,
    );
    assert.equal(bridgeRequest.safeParse({ acao: "guardar", mensagens: [{ ...msg, media: "x".repeat(60001) }], grupos: [] }).success, false);
    // anexo conferido sem partes novas: só o total
    assert.equal(bridgeRequest.safeParse({ acao: "total", mensagem: msg, total: 580 }).success, true);
    assert.equal(bridgeRequest.safeParse({ acao: "total", mensagem: msg, total: 5000 }).success, false);
    assert.equal(bridgeRequest.safeParse({ acao: "enviar" }).success, false);
  });
});

describe("readingStopped (importação manual como contingência)", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const h = (n: number) => new Date(now.getTime() - n * 3_600_000);
  it("só depois de 2 horas sem uma leitura com sucesso, ou desligada", () => {
    assert.equal(readingStopped({ mode: "ler", lastReadAt: h(1), lastRunAt: h(0) }, now), false);
    assert.equal(readingStopped({ mode: "ler", lastReadAt: h(3), lastRunAt: h(0) }, now), true, "corre mas falha");
    assert.equal(readingStopped({ mode: "ler", lastRunAt: h(0) }, now), false, "antes de haver lastReadAt");
    assert.equal(readingStopped({ mode: "parado", lastReadAt: h(0) }, now), true);
    assert.equal(readingStopped(null, now), true);
  });
});
