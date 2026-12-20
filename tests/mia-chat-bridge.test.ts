import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_MIA_SENDER, groupSenders, miaChatFromBridge, miaChatKey } from "@/lib/mia-chat-bridge";

const row = (over: Partial<Parameters<typeof miaChatFromBridge>[0][number]>) => ({
  chatJid: "g1@g.us",
  at: new Date("2026-12-21T09:00:00Z"),
  text: "texto",
  fromMe: false,
  senderJid: "mia@lid",
  senderName: "Mia",
  ...over,
});
const cfg = { chatJid: "g1@g.us", senderJid: "mia@lid" };

describe("miaChatFromBridge", () => {
  it("só o grupo configurado, com texto, por ordem", () => {
    const out = miaChatFromBridge(
      [
        row({ at: new Date("2026-12-21T10:00:00Z"), text: "#1402 updated" }),
        row({ chatJid: "outro@g.us", text: "outro grupo" }),
        row({ text: "   " }),
        row({ at: new Date("2026-12-21T08:00:00Z"), senderJid: "eu@lid", senderName: "Emanuel", text: "Hi Mia, #1402" }),
      ],
      cfg,
    );
    assert.deepEqual(out.map((m) => m.text), ["Hi Mia, #1402", "#1402 updated"]);
    assert.deepEqual(out.map((m) => m.sender), ["Emanuel", BRIDGE_MIA_SENDER]);
  });
  it("reconhece a Mia pelo identificador, não pelo nome", () => {
    const out = miaChatFromBridge([row({ senderName: "Outro nome" }), row({ senderJid: "x@lid", senderName: "Mia" })], cfg);
    assert.deepEqual(out.map((m) => m.sender), [BRIDGE_MIA_SENDER, "Mia"]);
  });
  it("sem configuração não devolve nada", () => {
    assert.deepEqual(miaChatFromBridge([row({})], null), []);
    assert.deepEqual(miaChatFromBridge([row({})], { chatJid: "g1@g.us", senderJid: "" }), []);
  });
  it("mensagens do próprio número nunca são da Mia", () => {
    const out = miaChatFromBridge([row({ fromMe: true })], cfg);
    assert.equal(out[0].sender, "JEL");
  });
});

describe("miaChatKey", () => {
  it("igual para o mesmo texto com espaços à volta", () => {
    const at = new Date("2026-12-21T09:00:00Z");
    assert.equal(miaChatKey(at, "mia", " ok "), miaChatKey(at, "mia", "ok"));
    assert.notEqual(miaChatKey(at, "mia", "ok"), miaChatKey(at, "emanuel", "ok"));
  });
  it("a hora conta ao minuto, como na exportação (ponte com segundos = importação manual)", () => {
    const ponte = new Date("2026-12-21T09:00:37Z");
    const exportada = new Date("2026-12-21T09:00:00Z");
    assert.equal(miaChatKey(ponte, "mia", "ok"), miaChatKey(exportada, "mia", "ok"));
    assert.notEqual(miaChatKey(new Date("2026-12-21T09:01:00Z"), "mia", "ok"), miaChatKey(exportada, "mia", "ok"));
  });
});

describe("groupSenders", () => {
  it("um por identificador, sem o próprio número", () => {
    const s = groupSenders([
      { senderJid: "a@lid", senderName: "", fromMe: false },
      { senderJid: "a@lid", senderName: "Mia", fromMe: false },
      { senderJid: "me@lid", senderName: "JEL", fromMe: true },
      { senderJid: "b@lid", senderName: "Emanuel", fromMe: false },
    ]);
    assert.deepEqual(s, [
      { jid: "b@lid", name: "Emanuel" },
      { jid: "a@lid", name: "Mia" },
    ]);
  });
});
