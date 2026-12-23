import { test } from "node:test";
import assert from "node:assert/strict";
import { ADDRESS_NOTICE_RE, addressNeedsManager, addressNoticeWindow, addressProven } from "@/lib/cs-address";

test("o aviso de morada é nosso, não do cliente", () => {
  assert.ok(ADDRESS_NOTICE_RE.test("Email de morada com erro enviado (18/12/2026) automaticamente pelo Shopify."));
  assert.ok(!ADDRESS_NOTICE_RE.test("Email do cliente: envia a morada completa."));
});

test("o prazo de 3 dias conta do primeiro aviso, mesmo com reenvios", () => {
  const w = addressNoticeWindow([
    { at: "2026-12-18T20:39:00Z", summary: "Email de morada com erro enviado (18/12/2026), reenvio." },
    { at: "2026-12-14T09:28:00Z", summary: "Email de morada com erro enviado (14/12/2026)." },
    { at: "2026-12-19T11:13:00Z", summary: "Sem resposta em 3 dias: morada atual confirmada." },
  ]);
  assert.equal(w?.sentAt.toISOString(), "2026-12-14T09:28:00.000Z");
  assert.equal(w?.deadline.toISOString(), "2026-12-17T09:28:00.000Z");
  assert.equal(addressNoticeWindow([{ at: "2026-12-14T09:28:00Z", summary: "Cliente pede a morada." }]), null);
});

test("caso de morada à espera do cliente não fica nos pendentes do Emanuel", () => {
  assert.equal(addressNeedsManager({ issueType: "alteracao_morada", status: "a_aguardar_cliente" }), false);
  assert.equal(addressNeedsManager({ issueType: "alteracao_morada", status: "para_aprovar" }), true);
  assert.equal(addressNeedsManager({ issueType: "alteracao_morada", status: "escalar" }), true);
  assert.equal(addressNeedsManager({ issueType: "cancelamento", status: "para_aprovar" }), false);
});

test("uma morada só conta como alterada com a morada que ficou na PrimeFlow", () => {
  assert.equal(addressProven({ done: true, address: "Via Esempio 1, 00100 Roma" }), true);
  for (const a of [null, undefined, { done: true, address: "" }, { done: true, address: "  " }, { done: false, address: "Via Esempio 1" }])
    assert.equal(addressProven(a), false);
});
