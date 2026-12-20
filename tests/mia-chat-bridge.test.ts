import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_MIA_SENDER, groupByName, miaChatFromBridge, miaChatKey } from "@/lib/mia-chat-bridge";

const row = (over: Partial<Parameters<typeof miaChatFromBridge>[0][number]>) => ({
  chatJid: "g1@g.us",
  at: new Date("2026-12-21T09:00:00Z"),
  text: "texto",
  fromMe: false,
  senderJid: "fornecedor@lid",
  senderName: "Fornecedor",
  ...over,
});
const cfg = { chatJid: "g1@g.us", teamJids: ["equipa@s.whatsapp.net"] };

describe("miaChatFromBridge", () => {
  it("lê o grupo inteiro, por ordem, só com texto e só do grupo configurado", () => {
    const out = miaChatFromBridge(
      [
        row({ at: new Date("2026-12-21T10:00:00Z"), text: "depois" }),
        row({ at: new Date("2026-12-21T09:00:00Z"), text: "antes", senderJid: "outro@lid", senderName: "~ Outra pessoa" }),
        row({ chatJid: "g2@g.us" }),
        row({ text: "  " }),
      ],
      cfg,
    );
    assert.deepEqual(out.map((m) => m.text), ["Outra pessoa: antes", "Fornecedor: depois"]);
    assert.deepEqual(out.map((m) => m.sender), [BRIDGE_MIA_SENDER, BRIDGE_MIA_SENDER]);
  });
  it("o nosso número e a equipa ficam do nosso lado, com o nome", () => {
    const out = miaChatFromBridge([row({ fromMe: true }), row({ senderJid: "equipa@s.whatsapp.net", senderName: "Emanuel" })], cfg);
    assert.deepEqual(out.map((m) => m.sender), ["JEL", "Emanuel"]);
    assert.deepEqual(out.map((m) => m.text), ["JEL: texto", "Emanuel: texto"]);
  });
  it("sem grupo configurado não lê nada", () => {
    assert.deepEqual(miaChatFromBridge([row({})], null), []);
    assert.deepEqual(miaChatFromBridge([row({})], { chatJid: "", teamJids: [] }), []);
  });
});

describe("miaChatKey", () => {
  it("igual para o mesmo texto com espaços à volta", () => {
    const at = new Date("2026-12-21T09:00:00Z");
    assert.equal(miaChatKey(at, "mia", " ok "), miaChatKey(at, "mia", "ok"));
    assert.notEqual(miaChatKey(at, "mia", "ok"), miaChatKey(at, "emanuel", "ok"));
  });
  it("a hora conta ao minuto, como na exportação (ponte com segundos = importação manual)", () => {
    const exportada = new Date("2026-12-21T09:00:00Z");
    assert.equal(miaChatKey(new Date("2026-12-21T09:00:37Z"), "mia", "ok"), miaChatKey(exportada, "mia", "ok"));
    assert.notEqual(miaChatKey(new Date("2026-12-21T09:01:00Z"), "mia", "ok"), miaChatKey(exportada, "mia", "ok"));
  });
});

describe("groupByName", () => {
  const chats = [
    { jid: "a@g.us", name: "Fulano: AB x Win-Win" },
    { jid: "b@g.us", name: "Chefe JEL" },
    { jid: "c@g.us", name: "Outro grupo" },
    { jid: "d@s.whatsapp.net", name: "Win Win" },
  ];
  it("encontra o grupo pelo nome, sem ligar a hífens, maiúsculas ou conversas individuais", () => {
    assert.equal(groupByName(chats, "win win"), "a@g.us");
    assert.equal(groupByName(chats, "chefe jel"), "b@g.us");
  });
  it("vazio se não houver ou se houver mais de um", () => {
    assert.equal(groupByName(chats, "inexistente"), "");
    assert.equal(groupByName([...chats, { jid: "e@g.us", name: "Win win 2" }], "win win"), "");
    assert.equal(groupByName([{ jid: "f@g.us", name: "Winwin" }], "win win"), "");
  });
});
