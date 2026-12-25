import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { askedHash, type AskedItem } from "@/lib/mia-asked-core";
import { blockedProofs, missingProof, OPENED_MAX_AGE_MS, proofBlocks, proofNeeds, tableProofError, tableProofNote, sameProduct, tableSubjects, type QuoteImages } from "@/lib/mia-proof-core";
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

  it("apanha pedidos sem as palavras habituais", () => {
    for (const t of ["Can we get the size chart", "Kindly forward the size chart.", "Customer is asking for the size guide.", "Could you send the sizing information", "Can we have the sizes in cm?", "Falta-nos a tabela de medidas.", "Quais são as medidas do tamanho L?", "Please send the size chart, thank you for your help.", "Please send the size chart so the customer can choose according to it.", "Precisamos da tabela de tamanhos, segundo o cliente."])
      assert.deepEqual(needs(t), ["tabela"], t);
  });

  it("falar de uma tabela que já existe não é pedi-la", () => {
    for (const t of ["Thank you for sending the size chart.", "The jacket does not match the supplier size chart.", "Segundo a vossa tabela de medidas, o L serve.", "O casaco não corresponde ao guia de tamanhos."])
      assert.deepEqual(needs(t), [], t);
  });

  it("sabe de que encomendas ou produtos se pede a tabela", () => {
    const one = "Could you send us the size chart?";
    assert.deepEqual(tableSubjects({ text: `1. #1001: ${one}\n2. #1002: any news?\n3. #1003: ${one}`, textPt: "" }).orders, ["1001", "1003"]);
    assert.deepEqual(tableSubjects({ text: `${one} https://a.example.com/products/um and https://a.example.com/products/dois`, textPt: "" }).links, ["um", "dois"]);
    const mixed = tableSubjects({ text: `1. #1001: ${one}\n2. ${one} https://a.example.com/products/dois`, textPt: "" });
    assert.deepEqual([mixed.orders, mixed.links], [["1001"], ["dois"]]);
    assert.ok(sameProduct("Ana | Casaco Demo / Blu / XL", "Ana | Casaco  demo"));
    assert.ok(!sameProduct("Ana | Casaco Demo Longo / Blu", "Ana | Casaco Demo"));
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

describe("trocas, outras formas de perguntar", () => {
  it("também seguram", () => {
    for (const t of ["#1001: please change the size to XL if you have it", "Change 1001-A to XL. Let us know if there is any difference in cost.", "Can we change 1001-A to XL?", "Is it too late to change the colour?", "1001-A: we need XL instead of L. Is it available?", "1001-A: can the customer swap to XL? How much extra is it?", "Ainda dá para trocar o tamanho para XL?", "1001-A: troquem para XL, se houver", "Podem trocar a cor para azul? Têm?", "Confirmem se há XL antes de trocar o tamanho", "The customer wants to change from M to L. Is that possible?", "Change size to XL, possible?", "Mudar a cor para preto, é possível?", "Troquem para o tamanho L se ainda houver", "Queria trocar para L, ainda vai a tempo?", "Trocar o M pelo L. Têm?", "Change to XL, do you have it?", "Trocar M por L, há stock?", "Trocar o M por um L, é possível?", "Before it is sent, please change to XL instead of L if you have it.", "Order not yet delivered, the customer wants XL instead of L, do you have it?"])
      assert.deepEqual(needs(t), ["troca"], t);
  });
  it("um pedido direto passa", () => {
    for (const t of ["#1001: could you please change 1001-A to Blu / XL?", "Podem trocar a parte 1001-A para Verde / XL?", "Please change 1001-A to M. If there is a fee, tell us before you accept it.", "#1001-A: you sent the wrong colour. Please replace it at no extra cost.", "1001-A: can you change the carrier? Is it possible?", "1001-A: send the product again. This is not an exchange. Tell us if there is any cost.", "1001-A: enviar de novo. Não é uma troca. Diga-nos se há algum custo.", "#1001: the customer received size M instead of L. Is it possible to send the right one?", "#1001: you have sent size M instead of L. Is it possible to send the right one?", "#1001: the parcel was delivered with size M instead of L. Is it possible to send the right one?", "#1001: size M was sent instead of L. Is it possible to send the right one?", "#1001: tracking hasn't changed, size M. Is it still possible to deliver?", "#1001: tracking has not changed, size M. Is it still possible to deliver before Friday?", "1001-A: please send a replacement. Tell us if there is any cost."])
      assert.deepEqual(needs(t), [], t);
  });
});

describe("contacto do transportador", () => {
  it("segura quando lhe dizemos que o temos", () => {
    assert.deepEqual(needs("Order #1001: delivery failed. We have given the customer the carrier's contact."), ["transportador"]);
    assert.deepEqual(needs("Order #1001: we have a phone number for the carrier if you need it."), ["transportador"]);
    assert.deepEqual(needs("Order #1001: any news?", "Temos um telefone do transportador."), ["transportador"]);
  });
  it("com outras palavras ou com uma negação ao lado", () => {
    for (const t of ["Not delivered, we have the carrier phone.", "We have a GOFO phone, we have not called yet.", "We already provided the courier contact to the customer.", "I have the courier contact.", "Here is the GOFO phone number.", "The GOFO contact is info@example.com", "We have the number of the carrier.", "The customer has our GOFO phone number.", "I have the courier's number.", "We've sent the customer the GOFO number.", "Temos o número do transportador.", "The customer was given the carrier phone.", "Here's the courier phone.", "GOFO phone: 0000", "We have no tracking update but we have the courier phone."])
      assert.deepEqual(needs(t), ["transportador"], t);
  });
  it("deixa pedir um contacto, usar os que ela deu e mandar o telefone do cliente", () => {
    for (const t of [
      "Could you please send us the GOFO contact details so the customer can arrange the new delivery?",
      "The customer has already called iMile with the contacts you gave us, and nobody answers.",
      "We have sent you the customer's phone number for the carrier.",
      "We have no contact for the carrier. Can you send us one?",
      "We have a tracking number from the carrier.",
      "We have sent the customer the tracking and the carrier will contact them.",
      "We gave the carrier the new phone number.",
      "We have no update from the courier, please send us their phone number.",
      "We have no news from the courier, can you give us a contact?",
      "Não temos o contacto do transportador. Podem enviar?",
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
