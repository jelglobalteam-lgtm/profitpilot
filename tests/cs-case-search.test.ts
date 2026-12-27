import { test } from "node:test";
import assert from "node:assert/strict";
import { buildCaseSearch, caseTexts, searchCases } from "@/lib/cs-case-search";

type Case = Parameters<typeof buildCaseSearch>[0][number];
const make = (id: string, over: Partial<Case>): Case => ({
  id,
  status: "para_aprovar",
  decision: null,
  issueType: "outro",
  threat: null,
  orderNumber: "",
  customerName: "",
  customerEmail: "",
  items: "",
  trackingStatus: "",
  lastCustomerEmailPt: "",
  lastCustomerEmailOriginal: "",
  proposedReply: "Gentile cliente",
  proposedReplyPt: "",
  complaintReason: "",
  requests: "",
  offered: "",
  decisionQuestion: "",
  managerNote: "",
  timeline: [],
  ...over,
});

const cases = [
  make("fechado", { status: "resolvido", orderNumber: "#9001", customerName: "José Exemplo", customerEmail: "jose@example.com" }),
  make("pendente", { orderNumber: "#9012", customerName: "Anna Muster", items: "Mocassins Exemplo, 42", lastCustomerEmailPt: "Boa tarde.\nOs sapatos são pequenos, quero trocar." }),
  make("texto", { status: "a_aguardar_cliente", trackingStatus: "Em trânsito, XX123456789YY", lastCustomerEmailPt: "É igual à encomenda 9001 da minha irmã." }),
  make("duas", { orderNumber: "#9030, #9031" }),
];
const index = buildCaseSearch(cases);
const ids = (q: string) => searchCases(index, q).map((h) => h.c.id);

test("número da encomenda, com ou sem #, em qualquer estado, e a encomenda antes de quem só a menciona", () => {
  assert.deepEqual(ids("9001"), ["fechado", "texto"]);
  assert.deepEqual(ids("#9001"), ["fechado", "texto"]);
  assert.deepEqual(ids("9031"), ["duas"]);
});

test("número incompleto encontra encomendas, com as pendentes à frente, e não rastreios", () => {
  assert.deepEqual(ids("90"), ["pendente", "duas", "fechado"]);
  assert.deepEqual(ids("1234"), []);
  assert.deepEqual(ids("12345678"), ["texto"]);
});

test("nome sem acentos, email, artigo e rastreio", () => {
  assert.deepEqual(ids("jose"), ["fechado"]);
  assert.deepEqual(ids("JOSE@example"), ["fechado"]);
  assert.deepEqual(ids("mocassins 42"), ["pendente"]);
  assert.deepEqual(ids("xx123456789yy"), ["texto"]);
});

test("texto do email: todas as palavras têm de existir e o excerto mostra onde", () => {
  assert.deepEqual(ids("anna trocar"), ["pendente"]);
  assert.deepEqual(ids("anna reembolso"), []);
  const found = searchCases(index, "sao pequenos")[0].found;
  assert.equal(found?.label, "Email do cliente");
  assert.equal(found?.match, "são");
  assert.equal(found?.before, "Boa tarde. Os sapatos ");
  assert.equal(searchCases(index, "9012")[0].found, null);
});

test("procura vazia ou só com símbolos não devolve nada; caracteres especiais não rebentam", () => {
  for (const q of ["", "  ", "#", "(", "[a", "*"]) assert.deepEqual(ids(q), []);
});

test("campos gravados como lista, objeto, número ou vazios não rebentam e procuram-se na mesma", () => {
  const odd = make("estranho", {
    orderNumber: 9077 as unknown as string,
    requests: ["trocar", "reembolso"] as unknown as string,
    offered: { valor: "cupão" } as unknown as string,
    managerNote: null as unknown as string,
    items: undefined as unknown as string,
  });
  const oddIndex = buildCaseSearch([odd]);
  for (const q of ["9077", "reembolso", "cupao"]) assert.equal(searchCases(oddIndex, q).length, 1, q);
});

test("no filtro escolhido, um número só encontra a própria encomenda, sem quem a menciona", () => {
  const own = (q: string) => searchCases(index, q, { ownOrder: true }).map((h) => h.c.id);
  assert.deepEqual(own("9001"), ["fechado"]);
  assert.deepEqual(own("#9001"), ["fechado"]);
  assert.deepEqual(own("9031"), ["duas"]);
  assert.deepEqual(own("90"), ["pendente", "duas", "fechado"]);
  assert.deepEqual(own("42"), []);
  // Nome, email e rastreio procuram-se como antes.
  assert.deepEqual(own("jose"), ["fechado"]);
  assert.deepEqual(own("anna trocar"), ["pendente"]);
  assert.deepEqual(own("mocassins 42"), ["pendente"]);
  assert.deepEqual(own("irmã 9001"), []);
  assert.deepEqual(own("123456789"), ["texto"]);
});

test("o número completo não traz encomendas maiores que o contêm", () => {
  const two = buildCaseSearch([make("maior", { orderNumber: "#19001" }), make("certa", { orderNumber: "#9001" })]);
  assert.deepEqual(searchCases(two, "9001", { ownOrder: true }).map((h) => h.c.id), ["certa"]);
  assert.deepEqual(searchCases(two, "900", { ownOrder: true }).map((h) => h.c.id), ["certa"]);
  const bigger = buildCaseSearch([make("maior", { orderNumber: "#19001" })]);
  assert.deepEqual(searchCases(bigger, "9001", { ownOrder: true }), []);
});

test("os textos do cartão são sempre texto, mesmo gravados como lista, vazios ou em falta", () => {
  const t = caseTexts({ offered: [], requests: ["Devolver", "Trocar"], complaintReason: null, items: "1x Casaco", orderNumber: "#1001" });
  assert.equal(t.offered, "");
  assert.equal(t.requests, "Devolver Trocar");
  assert.equal(t.complaintReason, "");
  assert.equal(t.items, "1x Casaco");
  assert.equal(t.orderNumber, "#1001");
  assert.ok(Object.values(t).every((v) => typeof v === "string"));
});
