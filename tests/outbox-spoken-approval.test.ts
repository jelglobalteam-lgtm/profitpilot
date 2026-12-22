import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { SPOKEN_DAILY_CAP, SPOKEN_MAX_AGE_MS, canApproveSpoken, outboxFingerprint } from "@/lib/whatsapp-outbox-core";

const row = {
  status: "por_aprovar",
  destino: "mia" as const,
  text: "Hi Mia, please hold #1001.",
  textPt: "Olá Mia, segure a #1001.",
  createdAt: new Date("2026-12-22T14:00:00Z"),
};
const approval = { quote: "podes enviar", saidAt: "2026-12-22T14:29:31Z", messageId: "cmsg_abc12345", fingerprint: outboxFingerprint(row) };
const base = { row, approval, spokenToday: 0, messageUsed: false, now: new Date("2026-12-22T14:30:00Z") };

describe("canApproveSpoken", () => {
  it("aprova com citação, hora, mensagem e o texto que foi mostrado", () => {
    const r = canApproveSpoken(base);
    assert.ok(r.ok);
    assert.equal(r.saidAt.toISOString(), "2026-12-22T14:29:31.000Z");
  });
  it("só para a Mia e só por aprovar", () => {
    assert.equal(canApproveSpoken({ ...base, row: { ...row, destino: "equipa" } }).ok, false);
    for (const status of ["aprovada", "a_enviar", "enviada", "por_confirmar", "falhou", "cancelada"])
      assert.equal(canApproveSpoken({ ...base, row: { ...row, status } }).ok, false, status);
  });
  it("recusa se mudou o inglês ou o português", () => {
    assert.equal(canApproveSpoken({ ...base, row: { ...row, text: "Hi Mia, please ship #1001." } }).ok, false);
    assert.equal(canApproveSpoken({ ...base, row: { ...row, textPt: "Olá Mia, envie a #1001." } }).ok, false);
  });
  it("recusa sem citação, sem id da mensagem ou com hora sem fuso", () => {
    for (const bad of [{ quote: "  " }, { messageId: "" }, { messageId: "123" }, { saidAt: "2026-12-22T14:29:31" }, { saidAt: "hoje" }, { fingerprint: "" }])
      assert.equal(canApproveSpoken({ ...base, approval: { ...approval, ...bad } }).ok, false, JSON.stringify(bad));
  });
  it("recusa um sim anterior à mensagem, velho ou no futuro", () => {
    assert.equal(canApproveSpoken({ ...base, approval: { ...approval, saidAt: "2026-12-22T13:59:59Z" } }).ok, false);
    assert.equal(canApproveSpoken({ ...base, now: new Date(Date.parse(approval.saidAt) + SPOKEN_MAX_AGE_MS + 1) }).ok, false);
    assert.equal(canApproveSpoken({ ...base, approval: { ...approval, saidAt: "2026-12-22T15:00:00Z" } }).ok, false);
  });
  it("um sim serve uma vez e há limite por dia", () => {
    assert.equal(canApproveSpoken({ ...base, messageUsed: true }).ok, false);
    assert.equal(canApproveSpoken({ ...base, spokenToday: SPOKEN_DAILY_CAP - 1 }).ok, true);
    assert.equal(canApproveSpoken({ ...base, spokenToday: SPOKEN_DAILY_CAP }).ok, false);
  });
});
