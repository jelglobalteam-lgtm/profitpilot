import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askedHash, type AskedItem } from "@/lib/mia-asked-core";
import { blockedProofs, missingProof, OPENED_MAX_AGE_MS, proofBlocks, proofNeeds, tableProofError, tableProofNote, tablesAsked, type QuoteImages } from "@/lib/mia-proof-core";
import { heldReason, shopsIn } from "@/lib/mia-review-core";
import { conversationImages, imagesContent } from "@/lib/primeflow/conversation-images";
import { acceptedQuote } from "@/lib/primeflow/core";

// Dados inventados, com a forma dos reais.
const needs = (text: string, textPt = "") => proofNeeds({ text, textPt });
const LINK = "https://loja.example.com/products/casaco-demo?variant=123";

describe("tabela de medidas", () => {
  it("apanha o pedido escrito de várias maneiras", () => {
    for (const t of [
      "Order #1001 (RivaSylt IT), part 1001-A: could you please send us the size chart in cm (chest, shoulders, sleeve, length)? The quotation only shows the recommended weight.",
      "Marlow & Co, order #1002: could you please send us the size chart for this jacket, including sleeve length? https://loja.example.com/products/casaco-demo",
      "Please share the measurements for each size.",
      "What is the chest width of size L?",
      "Which size should the customer take?",
      "A customer asks if it is true to size.",
    ]) assert.deepEqual(needs(t), ["tabela"], t);
    assert.deepEqual(needs("Order #1001: any news?", "Podem enviar a tabela de medidas?"), ["tabela"]);
  });

  it("não apanha queixas, defeitos nem as medidas de um pacote", () => {
    for (const t of [
      "Order #1001: the jacket does not match the size chart you sent. The customer wants a refund.",
      "Order #1001-A: the left sleeve is torn. Can you ship it again?",
      "Order #1001: can you confirm the weight and measurements of the parcel?",
      "Order #1001 (RivaSylt IT): is a new delivery booked?",
    ]) assert.deepEqual(needs(t), [], t);
  });

  it("conta as tabelas pedidas, para cada uma ter a sua prova", () => {
    const one = "Could you send us the size chart?";
    assert.equal(tablesAsked({ text: one, textPt: "" }), 1);
    assert.equal(tablesAsked({ text: `1. #1001: ${one}\n2. #1002: any news?\n3. #1003: ${one}`, textPt: "" }), 2);
    assert.equal(tablesAsked({ text: `${one} https://a.example.com/products/um and https://a.example.com/products/dois`, textPt: "" }), 2);
  });
});

describe("trocas", () => {
  it("segura as que perguntam stock, preço ou se ainda é possível", () => {
    const swap = `Order #1001 (RivaSylt IT). Please change part 1001-A to Blu / XL: ${LINK}`;
    assert.deepEqual(needs(swap), []);
    for (const q of ["Is it still possible?", "If the price is different, tell us before you change it.", "Is this variant available?", "If it costs more, tell us the price."])
      assert.deepEqual(needs(`${swap} . ${q}`), ["troca"], q);
    assert.deepEqual(needs("", "Podem trocar a parte 1001-A para Verde / XL? Há em stock?"), ["troca"]);
  });

  it("não confunde com uma morada, uma taxa ou outro ponto da mesma mensagem", () => {
    for (const t of [
      "Order #1001, 1x Casaco, Blu / XL. The customer corrected the address. Is it still possible to change it before delivery?",
      "Order #1001-A: delivery failed. Can GOFO update the address and deliver again? If there is a fee, tell us before you accept it.",
      "Order #1001: please check the price of this invoice line.",
      `1. #1001: please change 1001-A to Blu / XL.\n2. #1002: why is the price higher on the invoice?`,
    ]) assert.deepEqual(needs(t), [], t);
  });
});

describe("contacto do transportador", () => {
  it("segura quando lhe dizemos que o temos", () => {
    assert.deepEqual(needs("Order #1001: delivery failed. We have given the customer the carrier's contact."), ["transportador"]);
    assert.deepEqual(needs("Order #1001: we have a phone number for the carrier if you need it."), ["transportador"]);
    assert.deepEqual(needs("Order #1001: any news?", "Temos um telefone do transportador."), ["transportador"]);
  });
  it("deixa pedir um contacto, usar os que ela deu e mandar o telefone do cliente", () => {
    for (const t of [
      "Could you please send us the GOFO contact details so the customer can arrange the new delivery?",
      "The customer has already called iMile with the contacts you gave us, and nobody answers.",
      "We have sent you the customer's phone number for the carrier.",
      "We have no contact for the carrier. Can you send us one?",
      "We have a tracking number from the carrier.",
    ]) assert.deepEqual(needs(t), [], t);
  });
});

const item = (over: Partial<AskedItem> = {}): AskedItem => ({
  key: "m:1", text: "Order #1001: could you send us the size chart?", textPt: "Encomenda #1001: podem enviar a tabela de medidas?", reminder: false,
  readyAt: new Date("2026-01-10T10:00:00Z"), createdAt: new Date("2026-01-10T10:00:00Z"), sentAt: null, carriedBy: [], check: null, ...over,
});

describe("segurar e deixar passar", () => {
  it("fica segurado com a razão à vista até haver prova para aquele texto", () => {
    const i = item();
    const held = proofBlocks(i, null);
    assert.deepEqual(blockedProofs(held), ["tabela"]);
    assert.match(heldReason(held), /tabela de medidas/);
    const proof = { hash: askedHash(i), kinds: ["tabela"] };
    assert.deepEqual(proofBlocks(i, proof), []);
    assert.deepEqual(missingProof({ ...i, text: `${i.text} And the weight?` }, proof), ["tabela"]);
    assert.deepEqual(missingProof(i, { ...proof, kinds: ["troca"] }), ["tabela"]);
  });
  it("num lembrete com texto próprio só conta o inglês, que é o que segue", () => {
    assert.deepEqual(proofNeeds({ ...item(), text: "Order #1001: any news?", followUp: true }), []);
  });
});

describe("prova das imagens", () => {
  const now = new Date("2026-01-10T12:00:00Z");
  const q: QuoteImages = { productId: 7, name: "Casaco Demo", shop: "loja-a", accepted: "Fornecedor A", images: ["a", "b", "c"] };
  const at = new Date(now.getTime() - 3_600_000);

  it("só passa com todas as imagens abertas há pouco, na loja certa e com cotação aceite", () => {
    assert.equal(tableProofError(q, [{ at, shown: ["a", "b"] }, { at, shown: ["c"] }], ["loja-a"], now), null);
    assert.match(tableProofError(q, [{ at, shown: ["a"] }], [], now) ?? "", /Faltam abrir 2 de 3/);
    assert.match(tableProofError(q, [], [], now) ?? "", /não foram abertas/);
    assert.match(tableProofError(q, [{ at: new Date(now.getTime() - OPENED_MAX_AGE_MS), shown: ["a", "b", "c"] }], [], now) ?? "", /não foram abertas/);
    assert.match(tableProofError(q, [{ at, shown: ["a", "b", "c"] }], ["loja-b"], now) ?? "", /outra loja/);
    assert.match(tableProofError({ ...q, accepted: "" }, [{ at, shown: ["a", "b", "c"] }], [], now) ?? "", /cotação aceite/);
    assert.equal(tableProofError({ ...q, images: [] }, [{ at, shown: [] }], [], now), null);
    assert.match(tableProofNote(q, "Só fotografias do casaco."), /3 imagens abertas, sem tabela\. Só fotografias/);
  });

  it("a mesma imagem tem a mesma chave com ou sem filtro, e só conta a que foi mostrada", async () => {
    const att = (n: number) => ({ attachment_link: `https://ficheiros.example.com/${n}.png?assinatura=${n}` });
    const talk = { suppliers: [{ supplier_name: "A", conversation: [{ created_by: "Ana", created_at: "2026-01-01", attachment: [att(1)] }] }, { supplier_name: "B", conversation: [{ created_by: "Rui", created_at: "2026-01-02", attachment: [att(2), att(3)] }] }] };
    const all = conversationImages(talk).map((i) => i.key);
    assert.equal(new Set(all).size, 3);
    assert.deepEqual(conversationImages(talk, "B").map((i) => i.key), all.slice(1));
    const shown: string[] = [];
    await imagesContent(conversationImages(talk), 1, async (url) => { if (url.includes("/2.")) throw new Error("expirou"); return { data: "x", mimeType: "image/jpeg" }; }, shown);
    assert.deepEqual(shown, [all[0], all[2]]);
  });

  it("lê o fornecedor da cotação aceite e as lojas do texto", () => {
    const d = { quotation_requests: [{ product_id: "7", product_name: "Casaco Demo", store_name: "loja-a", approved_quotation_id: "9", quotations: [{ quotation_id: "8", supplier_name: "B" }, { quotation_id: "9", supplier_name: "A" }] }] };
    assert.deepEqual(acceptedQuote(d, 7), { name: "Casaco Demo", shop: "loja-a", accepted: "A" });
    assert.equal(acceptedQuote({ quotation_requests: [{ product_id: 7, quotations: [{ quotation_id: "8" }] }] }, 7).accepted, "");
    assert.equal(acceptedQuote(d, 8).accepted, "");
    assert.deepEqual(shopsIn("Order #1001 (RivaSylt IT)"), ["rivasylt-it"]);
  });
});
