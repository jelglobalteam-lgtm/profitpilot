import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { BRIDGE_MIA_SENDER, groupByName, miaChatFromBridge, miaChatFromExport, miaChatKey, repeatedMessages } from "@/lib/mia-chat-bridge";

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

describe("importação manual de contingência", () => {
  const at = (t: string) => new Date(`2026-12-21T${t}Z`);
  const mia = (t: string, text: string) => ({ at: at(t), from: "mia", text });

  it("a mesma mensagem pela ponte e pelo ficheiro não se repete, nos dois sentidos", () => {
    const ponte = [mia("09:00:37", "~Pessoa: #1001 shipped")];
    assert.deepEqual([...repeatedMessages([mia("09:00:00", "#1001 shipped")], ponte)], [0]);
    assert.deepEqual([...repeatedMessages([mia("09:00:00", "Pessoa Fornecedor: #1001 shipped")], ponte)], [0]);
    assert.deepEqual([...repeatedMessages(ponte, [mia("09:01:00", "#1001 shipped")])], [0]);
  });
  it("não confunde mensagens diferentes, de outro lado ou de outra hora", () => {
    const stored = [mia("09:00:37", "Pessoa: #1001 shipped")];
    assert.equal(repeatedMessages([mia("09:00:00", "#1002 shipped")], stored).size, 0);
    assert.equal(repeatedMessages([{ ...mia("09:00:00", "#1001 shipped"), from: "emanuel" }], stored).size, 0);
    assert.equal(repeatedMessages([mia("09:30:00", "#1001 shipped")], stored).size, 0);
    assert.equal(repeatedMessages([mia("09:00:00", "shipped")], stored).size, 0);
  });
  it("dois «ok» com um só guardado: entra o outro", () => {
    assert.equal(repeatedMessages([mia("09:00:00", "ok"), mia("09:01:00", "ok")], [mia("09:00:20", "Pessoa: ok")]).size, 1);
  });
  it("a que já tem a mesma chave fica com o índice único e não gasta outra", () => {
    const stored = [mia("09:00:20", "Pessoa: ok")];
    assert.equal(repeatedMessages([mia("09:00:20", "Pessoa: ok"), mia("09:00:40", "Outra: ok")], stored).size, 0);
  });
  it("do ficheiro só entra o que veio depois do que já foi lido, com nome e lado, sem linhas vazias", () => {
    const out = miaChatFromExport(
      [
        { at: at("08:00:00"), sender: "Ana", text: "antiga" },
        { at: at("10:00:00"), sender: "Ana", text: "<imagem omitida>" },
        { at: at("10:01:00"), sender: "Ana", text: "<documento omitido> Total Amount:€3" },
        { at: at("10:02:00"), sender: "Rui JEL", text: "obrigado" },
      ],
      { ours: ["Rui JEL"], readUntil: at("09:00:00"), toUtc: (d) => d },
    );
    assert.deepEqual(out.map((m) => [m.sender, m.text]), [
      [BRIDGE_MIA_SENDER, "Ana: <documento omitido> Total Amount:€3"],
      ["Rui JEL", "Rui JEL: obrigado"],
    ]);
  });
});
