import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { approvedBeforeResume, pauseNotice, pauseTime, toolRunsWhilePaused } from "@/lib/automation-pause-core";
import { caseBlocker, type SendCase } from "@/lib/mail/case-send-core";

describe("ferramentas com tudo parado", () => {
  it("as que enviam, pagam ou alteram param, mesmo com confirm", () => {
    for (const name of [
      "case_reply_send",
      "case_compensation_run",
      "whatsapp_send_request",
      "whatsapp_team_reply",
      "whatsapp_mia_ship_together",
      "whatsapp_mia_daily_list",
      "whatsapp_task_create",
      "primeflow_update_address",
      "primeflow_quote_request",
      "primeflow_quote_accept",
      "primeflow_special_request_create",
      "primeflow_dispute_create",
      "collection_import_run",
      "collection_import_save",
      "theme_replace",
      "mail_move",
    ]) {
      assert.equal(toolRunsWhilePaused(name, { confirm: true }), false, name);
      assert.equal(toolRunsWhilePaused(name, {}), false, name);
    }
  });
  it("uma ferramenta que ainda não se conhece para", () => {
    assert.equal(toolRunsWhilePaused("nova_ferramenta", {}), false);
  });
  it("as leituras continuam", () => {
    for (const name of ["list_stores", "mail_read", "primeflow_order", "whatsapp_messages", "whatsapp_image", "case_replies_pending", "google_ads_spend_today"]) {
      assert.equal(toolRunsWhilePaused(name, {}), true, name);
    }
  });
  it("Shopify: consulta passa, alteração não, esteja onde estiver no texto", () => {
    const run = (query: string) => toolRunsWhilePaused("shopify_graphql", { query, confirm: true });
    assert.equal(run("query { shop { name } }"), true);
    assert.equal(run("mutation { x }"), false);
    assert.equal(run("fragment F on Shop { name }\nmutation M { x }"), false);
    assert.equal(run(",,mutation{ x }"), false);
  });
});

describe("aviso", () => {
  it("diz quem parou, quando (hora de Lisboa) e manda terminar", () => {
    const s = pauseNotice({ paused: true, pausedAt: new Date("2026-07-01T11:05:00Z"), pausedByName: "Ana", resumedAt: null });
    assert.match(s, /^AUTOMATISMOS PARADOS por Ana a 01\/07 às 12:05/);
    assert.match(s, /termine já/);
    assert.equal(pauseTime(new Date("2026-12-22T12:05:00Z")), "22/12 às 12:05");
  });
});

describe("ao retomar", () => {
  const now = new Date("2026-12-22T12:00:00Z");
  const base: SendCase = {
    id: "1", store: "essenza-vera", status: "para_aprovar", decision: "aprovado", decidedAt: new Date("2026-12-22T08:00:00Z"),
    customerName: "Ana", customerEmail: "ana@example.com", language: "it", orderNumber: "#1000", templateLabel: "",
    proposedReply: "Gentile Ana, grazie per il messaggio.\nServizio Clienti Essenza Vera", proposedReplyPt: "",
    timeline: [], compensationStatus: null, attachments: [], sendState: null,
  };
  const resumedAt = new Date("2026-12-22T11:00:00Z");
  it("a resposta aprovada antes fica retida até se reler a encomenda", () => {
    assert.equal(caseBlocker(base, now), null);
    assert.match(caseBlocker({ ...base, resumedAt }, now) ?? "", /estado parados/);
    assert.equal(caseBlocker({ ...base, resumedAt }, now, new Set(["shopify"])), null);
  });
  it("a aprovada depois segue como sempre", () => {
    assert.equal(caseBlocker({ ...base, decidedAt: new Date("2026-12-22T11:30:00Z"), resumedAt }, now), null);
    assert.equal(approvedBeforeResume(null, resumedAt), false);
  });
});
