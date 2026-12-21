import { test } from "node:test";
import assert from "node:assert/strict";
import { attachmentName, attachmentRejection, attachmentsLocked } from "../src/lib/cs-reply-attachments.ts";

const open = { status: "para_aprovar", attachments: [] as { size?: number }[] };
const pdf = { type: "application/pdf", size: 200_000, name: "fatura.pdf" };

test("aceita imagem ou PDF numa resposta por aprovar", () => {
  assert.equal(attachmentRejection(open, pdf), null);
  assert.equal(attachmentRejection(open, { type: "image/jpeg", size: 10, name: "a.jpg" }), null);
});

test("recusa tipos, tamanhos e quantidades fora dos limites", () => {
  assert.match(attachmentRejection(open, { ...pdf, type: "application/zip" })!, /JPG, PNG, WEBP ou PDF/);
  assert.match(attachmentRejection(open, { ...pdf, size: 0 })!, /vazio/);
  assert.match(attachmentRejection(open, { ...pdf, size: 5 * 1024 * 1024 })!, /4 MB/);
  const five = { ...open, attachments: Array.from({ length: 5 }, () => ({ size: 1 })) };
  assert.match(attachmentRejection(five, pdf)!, /No máximo 5/);
  const heavy = { ...open, attachments: [{ size: 4_000_000 }, { size: 4_000_000 }, { size: 2_400_000 }] };
  assert.match(attachmentRejection(heavy, pdf)!, /10 MB/);
});

test("trava depois de aprovar, durante o envio e fora dos estados abertos", () => {
  const decidedAt = new Date("2026-12-20T10:00:00Z");
  assert.match(attachmentsLocked({ ...open, decision: "aprovado", decidedAt })!, /já está aprovada/);
  assert.match(attachmentsLocked({ ...open, sendState: { stage: "a_enviar" } })!, /está a sair/);
  assert.match(attachmentsLocked({ ...open, status: "a_aguardar_cliente" })!, /por aprovar/);
  assert.equal(attachmentsLocked({ ...open, status: "reembolso" }), null);
});

test("caso reaberto: a aprovação antiga já enviada não trava a nova resposta", () => {
  const decidedAt = new Date("2026-12-18T10:00:00Z");
  const sendState = { stage: "enviado", at: new Date("2026-12-18T10:05:00Z") };
  assert.equal(attachmentsLocked({ ...open, decision: "aprovado", decidedAt, sendState }), null);
});

test("nome seguro com a extensão do tipo", () => {
  assert.equal(attachmentName("Fotografia casaco #1268.HEIC.jpg", "image/jpeg"), "Fotografia-casaco-1268HEIC.jpg");
  assert.equal(attachmentName("", "application/pdf"), "anexo.pdf");
  assert.equal(attachmentName("çà é.png", "image/png"), "ca-e.png");
});
