import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { scanMiaCost } from "@/lib/cost-guard-core";
import { uniquePhotos } from "@/lib/mail/case-photos";
import { buildItems, keepWrong, messageContradicts, needsPhotoCheck, newReplyNote, orderOfPart, ordersOf, saysDifferent, wrongItemMessage, type ComparePart, type OrderLine } from "@/lib/photo-check-core";

type Case = Parameters<typeof needsPhotoCheck>[0];
const base = {
  issueType: "devolucao",
  complaintReason: "Diz que o casaco não corresponde às imagens do site",
  requests: "",
  lastCustomerEmailPt: "",
  lastCustomerEmailOriginal: "",
  status: "para_aprovar",
  decision: null,
  proposedReply: "Gentile cliente, ...",
  threat: null,
  images: [],
  photosLink: { url: "https://mail.hostinger.com/0/mailboxes/INBOX/1", count: 2 },
  photoCheck: null,
  pfDispute: null,
  orderNumber: "#1001",
} as unknown as Case;
const says = (complaintReason: string, more: object = {}) => saysDifferent({ ...base, complaintReason, ...more } as Case);

describe("o cliente diz que não é o artigo anunciado", () => {
  it("reconhece a queixa pelo motivo, pelo pedido ou pelo email", () => {
    for (const t of [
      "Diz que as fotografias do site são completamente diferentes do casaco recebido",
      "Não corresponde à fotografia do site",
      "Diz que o artigo não é coerente com a imagem do site",
      "não é o casaco anunciado, é diferente das fotografias",
      "Diz que o casaco recebido não é como nas fotografias da loja",
      "Cor e tecido diferentes da imagem",
      "Recebeu outro casaco",
      "Veio o modelo errado",
      "Recebi um casaco diferente",
      "Enviaram um produto diferente",
      "Recebeu artigos errados",
      "Os artigos não são iguais às fotografias",
      "O casaco não se parece com o da fotografia",
      "A cor não é a da fotografia",
      "O tecido não é o anunciado",
      "Não é o casaco que encomendei",
      "Veio um artigo que não encomendei",
      "Quer devolver porque recebeu um casaco diferente",
      "Quer trocar o casaco por ser diferente do anunciado",
      "Quer trocar por vir um modelo diferente",
      "Quer trocar porque é diferente",
    ]) assert.equal(says(t), true, t);
    assert.equal(says("", { requests: "Diz que recebeu outro artigo; pede o certo" }), true);
    assert.equal(says("", { lastCustomerEmailOriginal: "Il capo da me ricevuto non corrisponde a quello ordinato." }), true);
    assert.equal(says("", { lastCustomerEmailOriginal: "This is not what I ordered, it's the wrong item" }), true);
    assert.equal(says("", { issueType: "artigo_errado" }), true);
  });
  it("não abre por tamanho, atraso ou por não ter gostado", () => {
    for (const t of [
      "Quer devolver, não lhe serve",
      "O tamanho 45 fica pequeno; quer um tamanho diferente",
      "Os artigos não corresponderam às expectativas; por usar",
      "A qualidade não correspondeu às suas expectativas",
      "Rastreio parado, não sabe se vai chegar",
      "Viu dois débitos e só quer um artigo",
      "Morada diferente da encomenda",
      "O pagamento foi diferente do indicado",
      "Prazo de entrega diferente do anunciado",
      "Diz que recebeu outra resposta nossa",
      "Recebeu outro número de rastreio",
      "Quer trocar por uma cor diferente",
      "Quer trocar o casaco por um modelo diferente",
      "Quer um casaco diferente",
      "Cancelar o artigo que não aparece na conta",
    ]) assert.equal(says(t), false, t);
  });
});

describe("quando a janela abre sozinha", () => {
  const needs = (over: object) => needsPhotoCheck({ ...base, ...over } as Case);
  it("com fotografias, queixa e o caso à espera dele", () => assert.equal(needs({}), true));
  it("não abre sem fotografias, sem encomenda, já decidido, com disputa ou fora da lista dele", () => {
    assert.equal(needs({ photosLink: null }), false);
    assert.equal(needs({ orderNumber: "" }), false);
    assert.equal(needs({ decision: "aprovado" }), false);
    assert.equal(needs({ status: "a_aguardar_cliente" }), false);
    assert.equal(needs({ pfDispute: { status: "aberta" } }), false);
  });
  it("já respondida não volta, salvo se chegarem mais fotografias", () => {
    const photoCheck = { at: "", photoCount: 2, items: [{ key: "a", title: "Casaco", verdict: "igual" }] };
    assert.equal(needs({ photoCheck }), false);
    assert.equal(needs({ photoCheck, photosLink: { url: "x", count: 4 } }), true);
  });
});

it("um «não é o mesmo» anterior não se perde ao responder só pelos outros artigos", () => {
  const v = (key: string, verdict: "igual" | "diferente") => ({ key, title: key, verdict });
  assert.deepEqual(keepWrong([v("a", "diferente"), v("b", "igual")], [v("b", "igual")]), [v("a", "diferente"), v("b", "igual")]);
  assert.deepEqual(keepWrong([v("a", "diferente")], [v("a", "igual")]), [v("a", "igual")]);
  assert.deepEqual(keepWrong([v("encomenda", "diferente")], [v("a", "igual")]), [v("a", "igual")]);
});

const line = (title: string, variant: string, over: Partial<OrderLine> = {}): OrderLine => ({ order: "1001", title, variant, quantity: 1, url: "", images: [], ...over });
const part = (number: string, item: string): ComparePart => ({ number, item, quote: 10, blocked: "" });

describe("artigos e partes", () => {
  it("liga cada artigo à sua parte e junta os iguais", () => {
    const { items, others } = buildItems(
      [line("Rocco | Casaco", "Verde / XL"), line("Livio | Calças", "Azul / M"), line("Rocco | Casaco", "Verde / XL")],
      [part("1001-A-1", "Rocco | Casaco / Verde / XL"), part("1001-B-2", "Rocco | Casaco / Verde / XL"), part("1001-C-1", "Livio | Calças / Azul / M"), part("1001-D-1", "Outro / Preto")],
    );
    assert.deepEqual(items.map((i) => [i.title, i.quantity, i.parts.map((p) => p.number)]), [
      ["Rocco | Casaco", 2, ["1001-A-1", "1001-B-2"]],
      ["Livio | Calças", 1, ["1001-C-1"]],
    ]);
    assert.deepEqual(others.map((p) => p.number), ["1001-D-1"]);
  });
  it("artigo sem variante, parte repetida depois de um reenvio e o mesmo artigo noutra encomenda", () => {
    const { items, others } = buildItems([line("Gorro", ""), line("Gorro", "", { order: "1002" })], [part("1001-A-1", "Gorro"), { ...part("1001-A-1", "Gorro"), blocked: "Ainda não a pagámos à Mia" }, part("1002-A-1", "Gorro")]);
    assert.deepEqual(items.map((i) => i.parts.map((p) => p.number)), [["1001-A-1"], ["1002-A-1"]]);
    assert.equal(others.length, 0);
    assert.deepEqual([items[0].parts[0].quote, items[0].parts[0].blocked], [20, "Ainda não a pagámos à Mia"]);
  });
  it("números de encomenda", () => {
    assert.deepEqual(ordersOf("#1001, #1002, #1001"), ["1001", "1002"]);
    assert.equal(orderOfPart("1003-A-1"), "1003");
  });
});

describe("texto da disputa", () => {
  const one = [{ part: "1001-A-1", item: "Rocco | Casaco / Verde / XL", url: "https://loja.example/products/x?variant=1" }];
  it("diz a parte, a página e o que se pede, e nunca fala de custos nem os aceita", () => {
    const resend = wrongItemMessage(one, "reenviar", 1).en;
    assert.match(resend, /1001-A-1, Rocco \| Casaco/);
    assert.match(resend, /variant=1/);
    assert.match(resend, /first photo is from our product page/);
    assert.match(resend, /Please resend the correct item\.$/);
    assert.match(wrongItemMessage(one, "reembolso", 0).en, /The photos show what the customer received\.\nPlease refund this item\.$/);
    for (const s of ["reenviar", "reembolso"] as const) {
      assert.deepEqual(scanMiaCost(wrongItemMessage([...one, ...one], s, 2).en).accepts, []);
      assert.doesNotMatch(wrongItemMessage(one, s, 1).en, /cost|free|charge/i);
    }
  });
  it("trava um texto que pede o contrário da escolha", () => {
    for (const s of ["reenviar", "reembolso"] as const) {
      const { en } = wrongItemMessage(one, s, 1);
      assert.equal(messageContradicts(en, s), false);
      assert.equal(messageContradicts(en, s === "reenviar" ? "reembolso" : "reenviar"), true);
    }
  });
  it("a nota à rotina diz o que se abriu e o que o email não pode dizer", () => {
    const n = newReplyNote(["1001-A-1"], "reembolso");
    assert.match(n, /1001-A-1.*o reembolso/);
    assert.match(n, /Não abrir outra/);
    assert.doesNotMatch(n, /com o nosso fornecedor/);
    assert.match(n, /não prometer reenvio nem reembolso/);
    assert.doesNotMatch(n, /reenvio está decidido/);
  });
  it("no reenvio, o cliente não escolhe nem devolve, e só se lhe diz depois de a Mia confirmar", () => {
    const n = newReplyNote(["1001-A-1"], "reenviar");
    assert.match(n, /não prometer reenvio nem reembolso/);
    assert.match(n, /não dar ao cliente a escolha entre reenvio e reembolso, nem pedir o artigo de volta/);
    assert.match(n, /Quando a Mia confirmar o reenvio, propor outro email.*pode ficar com o que recebeu/);
  });
});

it("a mesma fotografia mandada duas vezes conta uma", () => {
  assert.deepEqual(uniquePhotos([{ hash: "a", n: 1 }, { hash: "b", n: 2 }, { hash: "a", n: 3 }]).map((p) => p.n), [1, 2]);
});
