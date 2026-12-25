import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { approvalNotice, noticeHours, type ToApprove } from "@/lib/mia-approval-notice-core";

const item = (key: string, o: Partial<ToApprove> = {}): ToApprove => ({ key, reminder: false, sentAt: null, carries: [], ...o });
const link = "https://exemplo.com/w";
const notice = (items: ToApprove[], told: string[] = []) => approvalNotice(items, new Set(told), link);

describe("aviso de mensagens à Mia por aprovar", () => {
  it("não sai das 23:00 às 8:00 de Lisboa, também no verão", () => {
    const at = (iso: string) => noticeHours(new Date(iso));
    assert.deepEqual([at("2026-12-25T22:59:00Z"), at("2026-12-25T23:00:00Z"), at("2026-12-26T03:00:00Z"), at("2026-12-26T07:59:00Z"), at("2026-12-26T08:00:00Z")], [true, false, false, false, true]);
    assert.deepEqual([at("2026-07-10T22:00:00Z"), at("2026-07-10T07:00:00Z")], [false, true]);
  });

  it("diz quantas são e a ligação, e guarda de quais avisou", () => {
    assert.deepEqual(notice([item("m:a")]), { text: `Há 1 mensagem para a Mia à espera de aprovação: ${link}`, keys: ["m:a"] });
    assert.match(notice([item("m:a"), item("f:b")], ["m:a"])!.text, /^Há 2 mensagens /);
  });
  it("sem nenhuma nova, não avisa", () => {
    assert.equal(notice([]), null);
    assert.equal(notice([item("m:a"), item("f:b")], ["m:a", "f:b"]), null);
  });
  it("pedidos já avisados que se juntaram numa mensagem não são novidade; com um novo, são", () => {
    assert.equal(notice([item("f:x", { carries: ["a", "b"] })], ["m:a", "m:b"]), null);
    assert.ok(notice([item("f:x", { carries: ["a", "c"] })], ["m:a", "m:b"]));
    // E o contrário: desfeita a mensagem, os pedidos dela já tinham sido avisados.
    assert.deepEqual(notice([item("f:x", { carries: ["a"] })])!.keys, ["f:x", "m:a"]);
  });
  it("um lembrete conta uma vez por envio", () => {
    const r = item("m:a", { reminder: true, sentAt: new Date("2026-12-24T10:00:00Z") });
    const first = notice([r], ["m:a"])!;
    assert.equal(notice([r], first.keys), null);
    assert.ok(notice([{ ...r, sentAt: new Date("2026-12-25T10:00:00Z") }], first.keys));
  });
});
