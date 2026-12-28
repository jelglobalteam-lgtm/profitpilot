import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { RUNNING, pauseNotice, type PauseState } from "@/lib/automation-pause-core";
import {
  ROUTINES,
  effectivePause,
  inboxRunOutcome,
  isLate,
  mailboxRoutine,
  nextRun,
  outboxRoutine,
  previousRun,
  routineOf,
  sinceLabel,
  toolRoutine,
  untilLabel,
  writeOutcome,
} from "@/lib/automations-core";
import { addressPlanReport, bypassReport, perProductReport } from "@/lib/primeflow/core";
import { storesOfMailbox, senderOf } from "@/lib/mail/case-send-core";

const at = (s: string) => new Date(s);
const iso = (d: Date | null) => d?.toISOString() ?? null;
const stopped = (when: string): PauseState => ({ paused: true, pausedAt: at(when), pausedByName: "Ana", resumedAt: null });
const lisbon = (time: string) => ({ kind: "horas", times: [time], tz: "Europe/Lisbon" }) as const;

describe("lista", () => {
  it("chaves únicas, nenhuma igual à do «Parar tudo», e todas dizem como se param", () => {
    assert.equal(new Set(ROUTINES.map((r) => r.key)).size, ROUTINES.length);
    assert.equal(routineOf("default"), undefined);
    for (const r of ROUTINES) assert.ok(r.stop || r.noStop, r.key);
  });
  it("cada caixa de email corresponde a uma loja com envio", () => {
    const boxes = ROUTINES.filter((r) => r.key.startsWith("caixa_")).map((r) => r.key.slice("caixa_".length));
    assert.equal(boxes.length, 4);
    for (const s of boxes) {
      const box = senderOf(s === "rivasylt" ? "rivasylt-it" : s)!.mailbox;
      assert.equal(mailboxRoutine(storesOfMailbox(box)), `caixa_${s}`);
    }
    assert.equal(mailboxRoutine(storesOfMailbox("outra@exemplo.pt")), null);
  });
});

describe("próxima e última hora marcada", () => {
  it("hora de Lisboa no inverno e no verão", () => {
    assert.equal(iso(nextRun(lisbon("08:05"), at("2026-12-23T21:00:00Z"), null)), "2026-12-24T08:05:00.000Z");
    assert.equal(iso(nextRun(lisbon("08:05"), at("2026-07-01T21:00:00Z"), null)), "2026-07-02T07:05:00.000Z");
  });
  it("na noite em que a hora muda", () => {
    assert.equal(iso(nextRun(lisbon("07:30"), at("2027-03-27T12:00:00Z"), null)), "2027-03-28T06:30:00.000Z");
    assert.equal(iso(nextRun(lisbon("07:30"), at("2027-10-30T12:00:00Z"), null)), "2027-10-31T07:30:00.000Z");
  });
  it("uma vez por semana, em UTC", () => {
    const s = { kind: "horas", times: ["04:00"], tz: "UTC", weekday: 0 } as const;
    assert.equal(iso(nextRun(s, at("2026-12-23T21:00:00Z"), null)), "2026-12-27T04:00:00.000Z");
    assert.equal(iso(nextRun(s, at("2026-12-27T04:00:00Z"), null)), "2027-01-03T04:00:00.000Z");
    assert.equal(iso(previousRun(s, at("2026-12-23T21:00:00Z"))), "2026-12-20T04:00:00.000Z");
  });
  it("de hora a hora", () => {
    const s = { kind: "hora_a_hora", minute: 35 } as const;
    assert.equal(iso(nextRun(s, at("2026-12-23T21:10:00Z"), null)), "2026-12-23T21:35:00.000Z");
    assert.equal(iso(nextRun(s, at("2026-12-23T23:35:00Z"), null)), "2026-12-24T00:35:00.000Z");
    assert.equal(iso(previousRun(s, at("2026-12-23T21:10:00Z"))), "2026-12-23T20:35:00.000Z");
  });
  it("com a leitura do WhatsApp: 15 minutos depois da última; sem hora marcada, nenhuma", () => {
    assert.equal(iso(nextRun({ kind: "ponte" }, at("2026-12-23T21:00:00Z"), at("2026-12-23T20:55:00Z"))), "2026-12-23T21:10:00.000Z");
    assert.equal(nextRun({ kind: "ponte" }, at("2026-12-23T21:00:00Z"), null), null);
    assert.equal(nextRun({ kind: "quando", when: "x" }, at("2026-12-23T21:00:00Z"), null), null);
  });
});

describe("texto das horas", () => {
  const now = at("2026-12-23T21:00:00Z");
  it("próxima", () => {
    assert.equal(untilLabel(at("2026-12-23T21:06:00Z"), now), "daqui a 6 min");
    assert.equal(untilLabel(at("2026-12-23T20:59:00Z"), now), "a qualquer momento");
    assert.equal(untilLabel(at("2026-12-23T22:05:00Z"), now), "hoje às 22:05");
    assert.equal(untilLabel(at("2026-12-24T07:30:00Z"), now), "amanhã às 07:30");
    assert.equal(untilLabel(at("2026-12-27T04:00:00Z"), now), "27/12 às 04:00");
  });
  it("última", () => {
    assert.equal(sinceLabel(now, now), "agora mesmo");
    assert.equal(sinceLabel(at("2026-12-23T20:46:00Z"), now), "há 14 min");
    assert.equal(sinceLabel(at("2026-12-23T07:58:00Z"), now), "hoje às 07:58");
    assert.equal(sinceLabel(at("2026-12-22T17:50:00Z"), now), "ontem às 17:50");
  });
});

describe("não correu à hora", () => {
  const box = routineOf("caixa_essenza-vera")!; // 9:20 e 17:20
  it("só depois da folga, e contra a última hora marcada", () => {
    const morning = at("2026-12-23T09:21:00Z");
    assert.equal(isLate(box, morning, at("2026-12-23T17:00:00Z")), false);
    assert.equal(isLate(box, morning, at("2026-12-23T18:00:00Z")), false);
    assert.equal(isLate(box, morning, at("2026-12-23T19:00:00Z")), true);
    assert.equal(isLate(box, at("2026-12-23T17:20:30Z"), at("2026-12-24T08:00:00Z")), false);
  });
  it("RivaSylt às 8:05, 10:05, 14:05, 18:05 e 22:05: os intervalos do dia e da noite não são atraso", () => {
    const riva = routineOf("caixa_rivasylt")!;
    const late = (last: string, now: string) => isLate(riva, at(last), at(now));
    assert.equal(late("2026-12-29T10:06:00Z", "2026-12-29T14:20:00Z"), false);
    assert.equal(late("2026-12-29T14:06:00Z", "2026-12-29T18:04:00Z"), false);
    assert.equal(late("2026-12-29T22:06:00Z", "2026-12-30T08:20:00Z"), false);
    // No verão, 22:05 e 8:05 de Lisboa são 21:05 e 7:05 UTC.
    assert.equal(late("2026-07-01T21:06:00Z", "2026-07-02T07:20:00Z"), false);
    // Falhou uma leitura: avisa hora e meia depois da hora marcada.
    assert.equal(late("2026-12-29T10:06:00Z", "2026-12-29T15:40:00Z"), true);
    assert.equal(late("2026-12-29T22:06:00Z", "2026-12-30T09:40:00Z"), true);
    // A leitura das outras lojas às 17:50 não esconde a falha das 18:05.
    assert.equal(late("2026-12-29T17:50:00Z", "2026-12-29T19:40:00Z"), true);
  });
  it("sem última vez conhecida não afirma nada", () => assert.equal(isLate(box, null, at("2026-12-23T19:00:00Z")), false));
  it("leitura do WhatsApp parada há mais de 45 minutos", () => {
    const r = routineOf("ponte")!;
    assert.equal(isLate(r, at("2026-12-23T20:30:00Z"), at("2026-12-23T21:00:00Z")), false);
    assert.equal(isLate(r, at("2026-12-23T20:00:00Z"), at("2026-12-23T21:00:00Z")), true);
  });
});

describe("o que cada botão trava", () => {
  const all = stopped("2026-12-23T10:00:00Z");
  it("«Parar tudo» para o que envia e não o que só lê", () => {
    for (const k of ["emails_envio", "compensacoes", "mia", "mia_lista", "primeflow_grupo", "primeflow_escrita", "equipa_avisos", "equipa_lembretes", "equipa_ber", "equipa_respostas", "shopify_escrita"])
      assert.equal(effectivePause(k, all, RUNNING).paused, true, k);
    for (const k of ["ponte", "primeflow_leitura", "controlo_falhas", "sync_vendas", "sync_anuncios", "caixa_rivasylt", "copia"])
      assert.equal(effectivePause(k, all, RUNNING).paused, false, k);
  });
  it("uma chave desconhecida fica travada pelo «Parar tudo»", () => assert.equal(effectivePause("nova", all, RUNNING).paused, true));
  it("o botão da rotina vale sozinho e continua depois de retomar tudo", () => {
    const p = effectivePause("mia", { ...RUNNING, resumedAt: at("2026-12-23T12:00:00Z") }, stopped("2026-12-23T09:00:00Z"));
    assert.equal(p.paused, true);
    assert.equal(p.routine, "Mensagens para a Mia");
    assert.equal(effectivePause("mia_lista", RUNNING, RUNNING).paused, false);
  });
  it("a última vez que se retomou é a mais recente das duas", () => {
    const g = { ...RUNNING, resumedAt: at("2026-12-23T12:00:00Z") };
    assert.equal(iso(effectivePause("emails_envio", g, { ...RUNNING, resumedAt: at("2026-12-23T15:00:00Z") }).resumedAt), "2026-12-23T15:00:00.000Z");
    assert.equal(iso(effectivePause("emails_envio", g, RUNNING).resumedAt), "2026-12-23T12:00:00.000Z");
  });
  it("o aviso diz que é só uma parte e que não é falha de acesso", () => {
    const text = pauseNotice(effectivePause("emails_envio", RUNNING, stopped("2026-12-23T09:00:00Z")));
    assert.match(text, /^ROTINA PARADA: «Envio de emails aos clientes» por Ana a 23\/12 às 09:00/);
    assert.match(text, /Não é uma falha de acesso/);
    assert.doesNotMatch(text, /AUTOMATISMOS PARADOS/);
  });
});

describe("a que rotina pertence", () => {
  it("cada mensagem da fila", () => {
    assert.equal(outboxRoutine("mia", ""), "mia");
    assert.equal(outboxRoutine("mia", "envio_junto"), "mia");
    assert.equal(outboxRoutine("mia", "lista_diaria"), "mia_lista");
    assert.equal(outboxRoutine("primeflow", ""), "primeflow_grupo");
    for (const k of ["lembrete", "colecao", "casos"]) assert.equal(outboxRoutine("equipa", k), "equipa_lembretes");
    for (const k of ["", "tarefa", null]) assert.equal(outboxRoutine("equipa", k), "equipa_avisos");
    assert.equal(outboxRoutine("equipa", "resposta"), "equipa_respostas");
  });
  it("cada ferramenta que altera; as leituras não pertencem a nenhuma", () => {
    assert.equal(toolRoutine("case_reply_send", {}), "emails_envio");
    assert.equal(toolRoutine("case_compensation_run", {}), "compensacoes");
    assert.equal(toolRoutine("primeflow_quote_request", {}), "primeflow_escrita");
    assert.equal(toolRoutine("primeflow_order", {}), null);
    assert.equal(toolRoutine("theme_replace", {}), "shopify_escrita");
    assert.equal(toolRoutine("shopify_graphql", { query: "mutation { x }" }), "shopify_escrita");
    assert.equal(toolRoutine("shopify_graphql", { query: "query { shop { name } }" }), null);
    for (const t of ["collection_import_run", "collection_import_save", "collection_build_apply"]) assert.equal(toolRoutine(t, {}), "shopify_escrita");
    assert.equal(toolRoutine("collection_import_pending", {}), null);
  });
});

describe("resultado de uma alteração", () => {
  const out = (text: string, isError = false) => ({ isError, content: [{ text }] });
  it("a pré-visualização não conta", () => assert.equal(writeOutcome({}, out("PRÉ-VISUALIZAÇÃO")), null));
  it("erros devolvidos pelo Shopify contam como erro, listas vazias não", () => {
    const go = { confirm: true };
    assert.equal(writeOutcome(go, out('{"x":{"userErrors":[]}}')), "ok");
    assert.equal(writeOutcome(go, out(JSON.stringify({ x: { userErrors: [{ message: "a" }] } }, null, 2))), "erro");
    assert.equal(writeOutcome(go, out('{"mediaUserErrors": [ {"message":"a"} ]}')), "erro");
    assert.equal(writeOutcome(go, out('{"loja":{"error":"sem acesso"}}')), "erro");
    assert.equal(writeOutcome(go, out("Feito", true)), "erro");
  });
  it("PrimeFlow: recusa é erro; sem nada para gravar não conta", () => {
    const go = { confirm: true };
    assert.equal(writeOutcome(go, out(perProductReport({ data: [{ product_id: 1, success: false, message: "limit" }] }, "Cotação pedida."))), "erro");
    assert.equal(writeOutcome(go, out(perProductReport({ success: false, message: "x" }, "Cotação pedida."))), "erro");
    assert.equal(writeOutcome(go, out(perProductReport({ data: [{ product_id: 1, success: true }] }, "Cotação pedida."))), "ok");
    assert.equal(writeOutcome(go, out(bypassReport({}, []))), "erro");
    assert.equal(writeOutcome(go, out(bypassReport({ ids: [1] }, []))), "ok");
    assert.equal(writeOutcome(go, out(`${bypassReport({ ids: [1] }, [])}\n[Contingência: lido com a outra chave]`)), "ok");
    assert.equal(writeOutcome(go, out(bypassReport({ ids: [1], error: [{ message: "Order not found", ids: [2] }] }, []))), "erro");
    assert.equal(writeOutcome(go, out(addressPlanReport({ error: "", writes: [], skipped: [] }, false))), null);
  });
});

describe("prova deixada pelas tarefas do Claude", () => {
  const startedAt = at("2026-12-23T17:20:00Z");
  it("acabou, parou, a meio ou ficou por acabar", () => {
    const now = at("2026-12-23T18:00:00Z");
    assert.equal(inboxRunOutcome({ startedAt, finishedAt: at("2026-12-23T17:30:00Z") }, now)?.ok, true);
    assert.equal(inboxRunOutcome({ startedAt, finishedAt: at("2026-12-23T17:30:00Z"), note: "PAROU: sem regras" }, now)?.ok, false);
    assert.equal(inboxRunOutcome({ startedAt, finishedAt: at("2026-12-23T09:30:00Z") }, now), null);
    assert.equal(inboxRunOutcome({ startedAt, finishedAt: null }, at("2026-12-23T21:00:00Z"))?.ok, false);
    assert.equal(inboxRunOutcome({}, now), null);
  });
});
