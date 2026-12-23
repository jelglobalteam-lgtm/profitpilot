import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  AUTO_SEND_DAILY_CAP,
  CLAIM_STALE_MS,
  SENDS_PER_RUN,
  canAutoApprove,
  classifyOutbox,
  cleanOutboxText,
  effectiveCategory,
  matchSentEcho,
  isUnread,
  pickForRun,
  staleClaims,
  textHash,
  type OutboxRow,
} from "@/lib/whatsapp-outbox-core";

describe("classifyOutbox", () => {
  it("dinheiro, reembolso e reclamação são sensíveis", () => {
    assert.equal(classifyOutbox("Please refund the product cost for #1001"), "reembolso");
    assert.equal(classifyOutbox("The invoice for #1001 shows 6 EUR, it should be 5"), "dinheiro");
    assert.equal(classifyOutbox("Can you review the quotation for this product?"), "dinheiro");
    assert.equal(classifyOutbox("We received the wrong colour in #1001"), "reclamacao");
  });
  it("pedido de rastreio ou de juntar partes é operacional", () => {
    assert.equal(classifyOutbox("Hi Mia, could you check the tracking of #1001? No update for 6 days."), "operacional");
    assert.equal(classifyOutbox("Please ship #1002 A and B together under one tracking number."), "operacional");
  });
  it("a categoria declarada só torna a mensagem mais sensível", () => {
    assert.equal(effectiveCategory("Please check tracking of #1001", "reclamacao"), "reclamacao");
    assert.equal(effectiveCategory("Please refund #1001", "operacional"), "reembolso");
  });
});

describe("canAutoApprove", () => {
  const base = { policy: "sensiveis_com_sim", category: "operacional" as const, autoApprovedToday: 0, firstInChat: false };
  it("por defeito tudo precisa do sim", () => {
    assert.equal(canAutoApprove({ ...base, policy: "tudo_com_sim" }).ok, false);
    assert.equal(canAutoApprove({ ...base, policy: undefined }).ok, false);
  });
  it("com a política do Emanuel, só operacionais, nunca a 1.ª mensagem, com limite diário", () => {
    assert.equal(canAutoApprove(base).ok, true);
    assert.equal(canAutoApprove({ ...base, category: "dinheiro" }).ok, false);
    assert.equal(canAutoApprove({ ...base, category: "reembolso" }).ok, false);
    assert.equal(canAutoApprove({ ...base, category: "reclamacao" }).ok, false);
    assert.equal(canAutoApprove({ ...base, firstInChat: true }).ok, false);
    assert.equal(canAutoApprove({ ...base, autoApprovedToday: AUTO_SEND_DAILY_CAP }).ok, false);
  });
});

describe("cleanOutboxText", () => {
  it("recusa vazio e demasiado longo, arruma espaços", () => {
    assert.equal(cleanOutboxText("   ").ok, false);
    assert.equal(cleanOutboxText("x".repeat(3001)).ok, false);
    const r = cleanOutboxText("Hi Mia,  \r\n\r\n\r\n\r\nThanks ");
    assert.deepEqual(r, { ok: true, text: "Hi Mia,\n\nThanks" });
  });
});

const row = (over: Partial<OutboxRow>): OutboxRow => ({
  id: "a",
  status: "aprovada",
  chatJid: "g1@g.us",
  text: "t",
  approvedAt: new Date("2026-12-21T09:00:00Z"),
  claimedAt: null,
  ...over,
});

describe("pickForRun", () => {
  it("só aprovadas do grupo permitido, por ordem de aprovação, com limite", () => {
    const rows = [
      row({ id: "1", approvedAt: new Date("2026-12-21T10:00:00Z") }),
      row({ id: "2", approvedAt: new Date("2026-12-21T09:00:00Z") }),
      row({ id: "3", status: "por_aprovar" }),
      row({ id: "4", chatJid: "outro@g.us" }),
      row({ id: "5" }),
      row({ id: "6" }),
    ];
    const ids = pickForRun(rows, ["g1@g.us"]).map((r) => r.id);
    assert.equal(ids.length, SENDS_PER_RUN);
    assert.deepEqual(ids, ["2", "5", "6"]);
    assert.ok(!ids.includes("3") && !ids.includes("4"));
    assert.deepEqual(pickForRun(rows, [""]), []);
  });
});

describe("isUnread", () => {
  const seenAt = new Date("2026-01-10T16:55:00Z");
  const later = new Date("2026-01-10T19:00:00Z");
  it("um texto livre para a equipa espera se alguém escreveu depois de o grupo ser lido", () => {
    assert.equal(isUnread({ kind: "", seenAt }, later), true);
    assert.equal(isUnread({ kind: "", seenAt: later }, later), false);
    assert.equal(isUnread({ kind: "", seenAt }, null), false);
  });
  it("lembretes da app e mensagens sem leitura registada não esperam", () => {
    assert.equal(isUnread({ kind: "lembrete", seenAt }, later), false);
    assert.equal(isUnread({ kind: "", seenAt: null }, later), false);
  });
});

describe("staleClaims", () => {
  it("levadas sem notícias passam a por confirmar", () => {
    const now = new Date("2026-12-21T10:00:00Z");
    const old = row({ id: "x", status: "a_enviar", claimedAt: new Date(now.getTime() - CLAIM_STALE_MS - 1) });
    const fresh = row({ id: "y", status: "a_enviar", claimedAt: new Date(now.getTime() - 60_000) });
    assert.deepEqual(staleClaims([old, fresh], now).map((r) => r.id), ["x"]);
  });
});

describe("matchSentEcho", () => {
  it("uma mensagem nossa com o mesmo texto confirma o envio, uma só vez", () => {
    const text = "Hi Mia,\n\nPlease check #1001.";
    const pending = [
      { id: "p1", chatJid: "g1@g.us", hash: textHash(text), status: "por_confirmar" as const },
      { id: "p2", chatJid: "g1@g.us", hash: textHash(text), status: "enviada" as const },
    ];
    const echoes = [
      { chatJid: "g1@g.us", msgId: "m0", fromMe: false, text },
      { chatJid: "g1@g.us", msgId: "m1", fromMe: true, text: "Hi Mia, Please check #1001." },
    ];
    assert.deepEqual(matchSentEcho(pending, echoes), [{ id: "p1", msgId: "m1" }]);
  });
});
