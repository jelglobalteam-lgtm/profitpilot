import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { simpleParser } from "mailparser";
import { buildRaw } from "../src/lib/mail/case-mail.ts";
import { caseBlocker, compose, threadBlocker, type SendCase, type Thread } from "../src/lib/mail/case-send-core.ts";
import { parseReply, replyPlainText } from "../src/lib/mail/reply-table.ts";

const TABLE = "| Taglia | Lunghezza | Torace |\n|---|---|---|\n| S | 61 | 98 |\n| M | 62,5 | 103 |";
const reply = (table: string) =>
  `Gentile Franco,\n\necco le misure dell'articolo Modello | Giacca (in cm):\n\n${table}\n\nRestiamo a disposizione.\n\nCordiali saluti,\nServizio Clienti RivaSylt`;

function makeCase(proposedReply: string): SendCase {
  const at = new Date("2026-12-18T08:00:00Z");
  return {
    id: "6b23ccdef7f0708bc8c15889", store: "rivasylt-it", status: "para_aprovar", decision: "aprovado",
    decidedAt: new Date("2026-12-18T10:00:00Z"), deletedAt: null, customerName: "Franco", customerEmail: "franco@example.com",
    language: "IT", orderNumber: "#1010", templateLabel: "", proposedReply, proposedReplyPt: "",
    timeline: [{ n: 1, at, summary: "1.º email", role: "cliente" }], openedAt: at, lastCustomerEmailAt: null,
    compensationStatus: null, replySealOk: true, cancelSecondDueAt: null, addressAdjusted: null, attachments: [], sendState: null,
  };
}
const NOW = new Date("2026-12-18T14:00:00Z");
const NONE = new Set<string>();

describe("tabela numa resposta", () => {
  it("sai como tabela em HTML e legível em texto simples", async () => {
    const mail = await simpleParser(await buildRaw(compose(makeCase(reply(TABLE)), null), []));
    const html = String(mail.html);
    assert.equal(html.match(/<tr>/g)?.length, 3);
    assert.match(html, /<th [^>]*>Lunghezza<\/th>/);
    assert.match(html, /<td [^>]*>62,5<\/td>/);
    assert.ok(!html.includes("|---"));
    assert.ok(html.includes("Modello | Giacca"), "a barra no nome do artigo fica");
    assert.ok(mail.text!.includes("S: Lunghezza 61; Torace 98\nM: Lunghezza 62,5; Torace 103"));
    assert.ok(!mail.text!.includes("---"));
  });

  it("o conteúdo das células não passa como HTML", () => {
    const html = compose(makeCase(reply(TABLE.replace("| 61 |", "| <b>61</b> |"))), null).html;
    assert.ok(html.includes("&lt;b&gt;61&lt;/b&gt;"));
  });

  it("aceita a tabela sem barras nas pontas e colada ao parágrafo", () => {
    const loose = "Misure:\nTaglia | Lunghezza | Torace\nS | 61 | 98\nM | 62,5 | 103\nSaluti";
    assert.deepEqual(parseReply(loose).blocks.map((b) => b.type), ["text", "table", "text"]);
  });

  it("os nomes de artigos com barra não são uma tabela", () => {
    for (const t of [
      "Riceverà una Dario | Giacca Vintage Dal Carattere Deciso (Blu / L) e un Roberto | Cappotto in Suede (Verde / L).",
      "Dario | Giacca | Blu\nRoberto | Cappotto | Verde",
      "Dario | Giacca (Blu)\nRoberto | Cappotto (Verde)\nMartino | Maglione (Bianco)",
    ]) {
      assert.deepEqual(parseReply(t), { blocks: [{ type: "text", text: t }], broken: false });
      assert.equal(replyPlainText(t), t);
    }
  });

  it("uma tabela com colunas a mais ou a menos fica retida", () => {
    assert.equal(caseBlocker(makeCase(reply(TABLE)), NOW), null);
    for (const bad of [TABLE.replace("| 98 |", "|"), "| Taglia | Torace |", TABLE.replace("|---|---|---|", "|---|---|"), "|---|---|\n| S | 61 |"])
      assert.match(caseBlocker(makeCase(reply(bad)), NOW) ?? "", /tabela/, bad);
  });

  it("reconhece o mesmo texto já enviado, com tabela ou com as barras antigas", () => {
    const c = makeCase(reply(TABLE));
    for (const text of [compose(c, null).text, c.proposedReply]) {
      const t: Thread = { received: [], sent: [{ date: new Date("2026-12-17T08:00:00Z"), messageId: "<x@y>", text }] };
      assert.match(threadBlocker(c, t, NONE) ?? "", /já saiu/);
    }
  });
});
