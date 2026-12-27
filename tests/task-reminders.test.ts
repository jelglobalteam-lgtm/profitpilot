import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  REMINDER_MESSAGES_PER_DAY,
  applyMentions,
  collectionCountdown,
  pendingCasesDigest,
  matchSender,
  planReminders,
  reminderKind,
  type ReminderTask,
} from "@/lib/task-reminders-core";
import { TEAM_DAILY_CAP, canAutoSendTeam } from "@/lib/whatsapp-outbox-core";

// 21/12/2026 10:00 em Lisboa (inverno = UTC).
const NOW = new Date("2026-12-21T10:00:00Z");
const link = (id: string) => `https://app.test/operacao/tarefas?tarefa=${id}`;
const task = (o: Partial<ReminderTask>): ReminderTask => ({
  id: "t1",
  key: "OP-1",
  title: "Tarefa",
  status: "todo",
  dueDate: null,
  assigneeKey: "user:a",
  assigneeName: "Ana Silva",
  lastReminderDay: "",
  ...o,
});

describe("reminderKind", () => {
  it("classifica atraso, hoje, amanhã e sem data", () => {
    assert.deepEqual(reminderKind(task({ dueDate: new Date("2026-12-19T18:00:00Z") }), NOW), { kind: "atraso", daysLate: 2 });
    assert.equal(reminderKind(task({ dueDate: new Date("2026-12-21T18:00:00Z") }), NOW)?.kind, "hoje");
    assert.equal(reminderKind(task({ dueDate: new Date("2026-12-22T18:00:00Z") }), NOW)?.kind, "amanha");
    assert.equal(reminderKind(task({ dueDate: new Date("2026-12-28T18:00:00Z") }), NOW), null);
    assert.equal(reminderKind(task({}), NOW)?.kind, "sem_data");
    assert.equal(reminderKind(task({ status: "done" }), NOW), null);
  });
});

describe("planReminders", () => {
  it("não lembra antes das 9h de Lisboa", () => {
    const r = planReminders({ tasks: [task({})], now: new Date("2026-12-21T08:30:00Z"), sentToday: 0, jids: new Map(), link });
    assert.equal(r.length, 0);
  });

  it("agrupa por pessoa, põe o atraso primeiro, menciona e leva o link", () => {
    const r = planReminders({
      tasks: [
        task({ id: "a", title: "Sem data" }),
        task({ id: "b", title: "Atrasada", dueDate: new Date("2026-12-18T18:00:00Z") }),
        task({ id: "c", assigneeKey: "user:b", assigneeName: "Rui", title: "Outra" }),
        task({ id: "d", assigneeKey: "", title: "Sem responsável" }),
      ],
      now: NOW,
      sentToday: 0,
      jids: new Map([["user:a", "351900000000@s.whatsapp.net"]]),
      link,
    });
    assert.equal(r.length, 2);
    assert.equal(r[0].assigneeKey, "user:a");
    assert.deepEqual(r[0].lines.map((l) => l.task.id), ["b", "a"]);
    assert.match(r[0].text, /^@351900000000, tem estas tarefas/);
    assert.match(r[0].text, /tarefa=b/);
    assert.match(r[0].text, /ainda não tem data\. Quer marcar uma/);
    assert.match(r[1].text, /^Rui, tem esta tarefa/);
    // O fim da mensagem concorda com o número de tarefas.
    assert.match(r[0].text, /marque-as como concluídas/);
    assert.match(r[1].text, /marque-a como concluída/);
  });

  it("não repete no mesmo dia e respeita o limite diário", () => {
    const tasks = Array.from({ length: 10 }, (_, i) => task({ id: `t${i}`, assigneeKey: `user:${i}` }));
    tasks[0].lastReminderDay = "2026-12-21";
    const r = planReminders({ tasks, now: NOW, sentToday: 2, jids: new Map(), link });
    assert.equal(r.length, REMINDER_MESSAGES_PER_DAY - 2);
    assert.ok(!r.some((m) => m.assigneeKey === "user:0"));
  });
});

describe("applyMentions", () => {
  const senders = [
    { jid: "1@s", name: "Ana Silva" },
    { jid: "2@s", name: "João" },
    { jid: "3@s", name: "João Pedro" },
  ];
  it("troca @Nome pelo número e devolve quem avisar", () => {
    assert.deepEqual(applyMentions("@Ana, falta a #1. Obrigado, @Ana.", ["Ana"], senders), {
      ok: true,
      text: "@1, falta a #1. Obrigado, @1.",
      jids: ["1@s"],
    });
    assert.deepEqual(applyMentions("@Ana Silva e @João Pedro", ["@Ana Silva", "João Pedro"], senders), {
      ok: true,
      text: "@1 e @3",
      jids: ["3@s", "1@s"],
    });
  });
  it("não mexe em nomes que só começam igual", () => {
    assert.equal(applyMentions("@Anabela e @Ana", ["Ana"], senders).ok && (applyMentions("@Anabela e @Ana", ["Ana"], senders) as { text: string }).text, "@Anabela e @1");
  });
  it("recusa em vez de adivinhar", () => {
    assert.equal(applyMentions("@Rita, olá", ["Rita"], senders).ok, false);
    assert.equal(applyMentions("Ana, olá", ["Ana"], senders).ok, false);
    assert.equal(applyMentions("@a", ["a", "b", "c", "d", "e", "f"], senders).ok, false);
  });
});

describe("matchSender", () => {
  const senders = [
    { jid: "1@s", name: "Ana Silva" },
    { jid: "2@s", name: "João" },
    { jid: "3@s", name: "João Pedro" },
  ];
  it("liga pelo nome igual ou pelo primeiro nome único", () => {
    assert.equal(matchSender("ana silva", senders), "1@s");
    assert.equal(matchSender("Ana", senders), "1@s");
  });
  it("na dúvida não liga", () => {
    assert.equal(matchSender("João Costa", senders), "");
    assert.equal(matchSender("", senders), "");
  });
});

describe("collectionCountdown", () => {
  const at = (iso: string) => new Date(iso);
  it("conta a partir de 4 dias antes e avisa o atraso", () => {
    const t = collectionCountdown(
      [
        { name: "Loja A", lastAt: at("2026-12-18T12:00:00Z"), lastTag: "AC060" }, // faltam 4
        { name: "Loja B", lastAt: at("2026-12-15T12:00:00Z"), lastTag: "" }, // falta 1
        { name: "Loja C", lastAt: at("2026-12-10T12:00:00Z"), lastTag: "" }, // atrasada 4
        { name: "Loja D", lastAt: at("2026-12-20T12:00:00Z"), lastTag: "" }, // fora da janela
        { name: "Loja E", lastAt: null, lastTag: "" },
      ],
      NOW,
    );
    assert.ok(t);
    assert.match(t, /Loja C: a nova coleção está atrasada há 4 dias/);
    assert.match(t, /Loja B: falta 1 dia/);
    assert.match(t, /Loja A: faltam 4 dias .*AC060/);
    assert.ok(!t.includes("Loja D") && !t.includes("Loja E"));
    assert.ok(t.indexOf("Loja C") < t.indexOf("Loja B"));
  });
  it("hoje é dia", () => {
    assert.match(collectionCountdown([{ name: "X", lastAt: at("2026-12-14T12:00:00Z"), lastTag: "" }], NOW) ?? "", /hoje é dia/);
  });
  it("nada a dizer", () => {
    assert.equal(collectionCountdown([{ name: "X", lastAt: at("2026-12-20T12:00:00Z"), lastTag: "" }], NOW), null);
  });
});

describe("canAutoSendTeam", () => {
  it("o grupo da equipa recebe sem aprovação, até ao travão diário; a Mia nunca", () => {
    assert.equal(canAutoSendTeam({ destino: "equipa", sentToday: 0 }).ok, true);
    assert.equal(canAutoSendTeam({ destino: "equipa", sentToday: TEAM_DAILY_CAP }).ok, false);
    assert.equal(canAutoSendTeam({ destino: "mia", sentToday: 0 }).ok, false);
  });
});

describe("previewParts", () => {
  it("mostra o nome na menção e separa os links", async () => {
    const { previewParts } = await import("@/lib/whatsapp-preview");
    const p = previewParts("@351900000000, veja https://app.test/x?tarefa=1 hoje", { "351900000000": "Ana" });
    assert.deepEqual(p, [
      { kind: "mention", text: "@Ana" },
      { kind: "text", text: ", veja " },
      { kind: "link", text: "https://app.test/x?tarefa=1" },
      { kind: "text", text: " hoje" },
    ]);
    assert.deepEqual(previewParts("@351911111111", {}), [{ kind: "mention", text: "@351911111111" }]);
  });
});

describe("pendingCasesDigest", () => {
  const L = "https://app.test/operacao/atendimento?tab=casos";
  const at = (iso: string) => new Date(iso);
  const OLD = at("2026-11-10T12:00:00Z");
  const client = (iso: string) => ({ lastCustomerAt: at(iso), fromUs: false, outreachAt: null, createdAt: OLD });
  const us = (iso: string | null) => ({ lastCustomerAt: OLD, fromUs: true, outreachAt: iso ? at(iso) : null, createdAt: OLD });

  it("agrupa pelo último email do cliente e põe à parte os casos em que escrevemos nós", () => {
    const t = pendingCasesDigest(
      [
        client("2026-12-19T12:00:00Z"), // 2 dias, num caso aberto há 41
        client("2026-12-06T12:00:00Z"), // 15 dias
        client("2026-12-19T20:00:00Z"),
        client("2026-12-20T23:30:00Z"), // ontem em Lisboa
        client("2026-12-21T00:30:00Z"), // hoje: fica de fora
        us("2026-12-18T09:00:00Z"),
        us(null), // sem data da proposta: conta a criação do caso
        us("2026-12-21T08:00:00Z"), // preparado hoje: fica de fora
      ],
      NOW,
      L,
    );
    assert.equal(
      t,
      `Há 6 casos por decidir no Atendimento, de dias anteriores.\n\nCliente à espera (4), pelo último email dele:\n• 1 há 15 dias\n• 2 há 2 dias\n• 1 há 1 dia\n\nEscrevemos nós, sem email novo do cliente: 2\n\nVer e decidir: ${L}`,
    );
  });
  it("só mostra a parte que tem casos", () => {
    const a = pendingCasesDigest([client("2026-12-20T12:00:00Z")], NOW, L);
    assert.match(a ?? "", /^Há 1 caso por decidir/);
    assert.doesNotMatch(a ?? "", /Escrevemos nós/);
    const b = pendingCasesDigest([us("2026-12-20T12:00:00Z")], NOW, L);
    assert.doesNotMatch(b ?? "", /Cliente à espera/);
  });
  it("sem casos antigos não sai mensagem", () => {
    assert.equal(pendingCasesDigest([client("2026-12-21T08:00:00Z")], NOW, L), null);
    assert.equal(pendingCasesDigest([], NOW, L), null);
  });
});
