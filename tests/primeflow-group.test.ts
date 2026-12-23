import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { pendingDecisions, pendingHref } from "@/lib/cs-pending-items";
import { groupPeople, readableMentions } from "@/lib/primeflow-group-core";
import { applyMentions } from "@/lib/task-reminders-core";
import { bridgeRequest } from "@/lib/whatsapp-bridge-core";
import { SENDS_PER_RUN, canApproveSpoken, canAutoSendTeam, outboxFingerprint, pickForRun, type OutboxRow } from "@/lib/whatsapp-outbox-core";
import { membrosDoGrupo } from "../whatsapp-ponte/mensagem.mjs";

const members = [
  { jid: "1000001@lid", phone: "351900000001" },
  { jid: "1000002@lid", phone: "351900000002" },
  { jid: "1000003@lid", phone: "351900000003" },
  { jid: "1000004@lid", phone: "" },
];

describe("pessoas do grupo da PrimeFlow", () => {
  it("dá o nome de quem já escreveu, o escolhido na app vale primeiro, e tira o nosso lado", () => {
    const people = groupPeople(members, [{ jid: "351900000001@s.whatsapp.net", name: "Ana Exemplo" }], { jid: "1000002@lid", name: "Rui Exemplo" }, ["351900000003", "1000004@lid"]);
    assert.deepEqual(people, [
      { jid: "1000001@lid", phone: "351900000001", name: "Ana Exemplo" },
      { jid: "1000002@lid", phone: "351900000002", name: "Rui Exemplo" },
    ]);
  });
  it("a menção leva o endereço do grupo e lê-se com o nome", () => {
    const people = groupPeople(members, [], { jid: "1000002@lid", name: "Rui Exemplo" }).filter((p) => p.name);
    const m = applyMentions("Olá @Rui Exemplo, preciso de ajuda.", ["Rui Exemplo"], people);
    assert.deepEqual(m, { ok: true, text: "Olá @1000002, preciso de ajuda.", jids: ["1000002@lid"] });
    assert.equal(readableMentions("Olá @1000002, preciso de ajuda.", { "1000002": "Rui Exemplo" }), "Olá @Rui Exemplo, preciso de ajuda.");
  });
  it("sem saber quem é a pessoa, recusa com a mensagem do grupo certo", () => {
    const m = applyMentions("Olá @Rui", ["Rui"], [], (n) => `Quem é ${n}?`);
    assert.deepEqual(m, { ok: false, error: "Quem é Rui?" });
  });
});

describe("ponte: participantes", () => {
  it("lê o endereço do grupo e o número, nos dois formatos", () => {
    assert.deepEqual(
      membrosDoGrupo([{ id: "1000001@lid", phoneNumber: "351900000001@s.whatsapp.net" }, { id: "351900000002:3@s.whatsapp.net" }, { id: "1000004@lid" }, {}]),
      [{ jid: "1000001@lid", telefone: "351900000001" }, { jid: "351900000002@s.whatsapp.net", telefone: "351900000002" }, { jid: "1000004@lid", telefone: "" }],
    );
    assert.deepEqual(membrosDoGrupo(undefined), []);
  });
  it("a app aceita grupos com e sem participantes", () => {
    const r = bridgeRequest.safeParse({ acao: "guardar", mensagens: [], grupos: [{ jid: "a@g.us", nome: "A" }, { jid: "b@g.us", nome: "B", membros: [{ jid: "1000001@lid", telefone: "" }] }] });
    assert.equal(r.success, true);
  });
});

describe("envio para a PrimeFlow", () => {
  const now = new Date("2026-01-02T10:00:00Z");
  it("nunca sai sem o sim da app", () => {
    assert.equal(canAutoSendTeam({ destino: "primeflow", sentToday: 0 }).ok, false);
    const row = { status: "por_aprovar", destino: "primeflow" as const, text: "Olá", textPt: "", createdAt: new Date("2026-01-02T09:00:00Z") };
    const approval = { quote: "Sim", saidAt: "2026-01-02T09:30:00Z", messageId: "cmsg_abcdefgh1", fingerprint: outboxFingerprint(row) };
    assert.equal(canApproveSpoken({ row, approval, spokenToday: 0, messageUsed: false, now }).ok, false);
  });
  it("só leva o que ainda cabe na execução", () => {
    const rows: OutboxRow[] = ["1", "2", "3", "4"].map((id) => ({ id, status: "aprovada", chatJid: "p@g.us", text: "x", approvedAt: now, claimedAt: null }));
    assert.equal(pickForRun(rows, ["p@g.us"]).length, SENDS_PER_RUN);
    assert.equal(pickForRun(rows, ["p@g.us"], 1).length, 1);
    assert.equal(pickForRun(rows, ["p@g.us"], 0).length, 0);
  });
  it("tem linha própria no Para decidir, fora das mensagens à Mia", () => {
    const o = { status: "por_aprovar", miaMessageIds: [], reason: "Pedir ajuda", text: "", at: null };
    const { items } = pendingDecisions({ cases: [], miaDrafts: [], counterOffers: [], invoiceMessages: [], outbox: [{ ...o, primeflow: true }, o] });
    assert.deepEqual(items.map((i) => [i.key, i.count]), [["mia", 1], ["primeflow", 1]]);
    assert.equal(pendingHref("primeflow"), "/operacao/whatsapp#primeflow");
  });
});
