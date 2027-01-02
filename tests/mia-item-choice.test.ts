import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { checkBeforeSend, keepOut, listRef, nightlyAlert, stillStopped } from "@/lib/mia-daily-list";
import { itemChoices, WAITING_HOW, type Talk } from "@/lib/mia-item-choice";

// Encomendas inventadas; as frases têm a forma das que se escrevem no grupo.
const at = (day: number, hour = 3, min = 0) => new Date(Date.UTC(2026, 11, day, hour, min));
const mia = (text: string, d: Date): Talk => ({ at: d, text, mia: true });
const us = (text: string, d: Date): Talk => ({ at: d, text, mia: false });
const open = (...talk: Talk[]) => [...itemChoices(talk).open.keys()];

const LIST = "Here is today's list. Everything is paid, please keep items of the same order together:\n\n1001-A-1\n1001-A-2\n1002-A-1";
const ASK = mia("1001-A\nhttps://loja.example/products/casaco\nThis specific product from your order has no exact match, and available alternatives differ significantly; please confirm whether you would like to accept a similar item instead.", at(10, 3, 50));
const AGAIN = mia("1001-A-1\n1001-A-2\n?Have you confirmed the similar products for these two items? Which variant of the similar product should be used for fulfillment? @222510243180000", at(11, 3, 46));

describe("perguntas da Mia que ficam à espera de uma escolha", () => {
  it("reconhece as formas em que ela pergunta", () => {
    for (const text of [
      ASK.text,
      AGAIN.text,
      "1001-A-1\n1001-A-2\nPlease confirm which substitute item you intend to use to fulfill these two orders before proceeding with shipment; you still haven’t confirmed which substitute item will be used.",
      "<imagem omitida> 1001-A\nThe factory is consistently out of stock for this product. Would this similar item be acceptable to you?",
      "<imagem omitida> 1001\nHi,friend ，do you accept this similar product?",
      "1001\nPlease confirm the two items in this order with me. Which color should replace the brown?",
      "Could you confirm if order 1001 consists of a top in size 2XL and trousers in size XL?",
      "#1001 The white is sold out. Can we send beige instead?",
      "#1001 This item is unavailable. Do you accept a replacement?",
      "1001\nThere is no exact match. Do you accept the similar one in the photos?",
      "#1001 This item is out of stock. Here are photos of a similar product, would you accept it?",
      "#1001 The original is sold out, please see the photo and let me know if the similar one is ok.",
      "#1001 Please confirm the similar product before payment.",
      "1001-A Please check the photos and confirm which color you want.",
      "#1001 no stock in black, do you want brown?",
      "#1001 We only have XL. Is that ok?",
      "#1001 please confirm the colour before delivery",
      "#1001 Sold out. Would you like a refund or another one?",
      "1001- A\n1001-B\nA new factory can provide the green version at a price of €22.\nIf this is acceptable to you, I will update the quote.",
    ]) assert.deepEqual(open(mia(text, at(10))), ["1001"], text);
  });
  it("o que não é uma pergunta sobre o artigo não tira a encomenda da lista", () => {
    for (const text of [
      "#1001\nA redelivery fee of 8.96 EUR applies. Please confirm whether you accept this charge.",
      "*#1001-A*：The products in the order have not yet arrived at the warehouse; they are expected on December 30th.",
      "#1001 ：Updated to the color and size specified by the customer",
      "1001-A-1\n1001-A-2",
      "?",
      "350＄=327.51€\nAll left:327.51-27.03= €300.48 pls check the same item?",
      "#1001\nThe product is correct, it is the printed version. Please explain this to the customer.",
      "*#1001-A*：We already resent it for free, why would we also need to issue a refund?\nThe version of the jacket they received is fleece-lined. Please try to offer them a discount.",
      "#1001-A out of stock, we will ship tomorrow when restocked. Please let me know if you have questions",
      "#1001 the customer says the colour is wrong, can you send me photos?",
      "#1001 Please confirm payment; the other colours were already shipped.",
      "#1001 : please let the customer know the sizes run small",
      "*#1001-A*: The printed version takes 3-7 days. Please confirm the address.",
      "#1001 Can you confirm the customer received the correct colour?",
      "1001-B : Please send me the photos of the replacement products.",
      "All available variants for similar products are displayed; please select the ones you need.",
    ]) assert.deepEqual(open(mia(text, at(10))), [], text);
  });
  it("numa mensagem com várias encomendas, só conta a da pergunta", () => {
    assert.deepEqual(open(mia("*#1002-A*：It will ship tomorrow.\n*#1001-A*：out of stock, would you accept a similar item?\n*#1003-A*：ok", at(10))), ["1001"]);
  });
  it("várias encomendas na mesma frase ficam todas à espera", () => {
    assert.deepEqual(open(mia("Orders #1001, #1002 are out of stock, would you accept a similar item?", at(10))), ["1001", "1002"]);
  });
  it("junta a pergunta ao número que veio na mensagem ao lado", () => {
    assert.deepEqual(open(mia("Would you accept similar products offered by the factory?", at(10, 12, 2)), mia("<imagem omitida> 1001-B\nproduct in your store", at(10, 12, 2))), ["1001"]);
  });
});

describe("o que fecha a pergunta", () => {
  it("a lista diária, uma pergunta de volta ou um «ainda não» não são resposta, e a espera não caduca", () => {
    const talk = [
      ASK,
      us("Could you send photos from the similar?", at(10, 10)),
      us("But do you have real photos or just Ai photos?", at(10, 10, 7)),
      us('*#1001-A* (RivaSylt IT)\nDoes "no exact match" apply only to the colour Nero Bianco, or also to Nero? https://loja.example/products/casaco?variant=1\n\nThank you.', at(10, 11)),
      us(LIST, at(11)),
      AGAIN,
      us("Order #1001. Sorry, this order should not have been on today's list. Please do not ship it yet. We have not chosen the substitute item.", at(12)),
      us("#1001: we asked the customer if the similar item is ok, we will let you know.", at(12, 5)),
      us("*#1002-A* (RivaSylt IT)\nPlease change it to the black version.", at(12, 6)),
      us("1. #1001-A\nIf there is a fee, tell us before you accept it. Has it left the warehouse?", at(12, 7)),
      us("#1001-A: delivery address: Via Verde 3, size of the building unknown", at(12, 8)),
    ];
    const r = itemChoices(talk);
    assert.deepEqual([...r.open], [["1001", ASK.at]]);
    assert.equal(r.answered.size, 0);
  });
  it("pedir fotografias ou preço, ou dizer que se vai ver, não é escolher", () => {
    for (const text of [
      "Please send photos of the similar one",
      "Send me real photos of the black one",
      "1001: please send photos of the similar item",
      "1001 what is the price of the similar one",
      "1001 the similar one is too different",
      "1001 the customer wants to see the similar one",
      "1001 I need to think about the colour",
      "1001 we would like to know the material of the similar one",
      "1001 we need the measurements of the similar one",
      "Let me check with the customer about the colour, 1001",
      "*#1001-A* (RivaSylt IT)\nPlease send us the photos of the similar coat.",
      "do you have any similar with a longer sleeve? can be without the pattern there",
      "Ok, so we are going to send a email to the client asking for a change of color. Because that one that you show us is not acceptable",
    ]) assert.deepEqual(open(ASK, us(text, at(10, 9))), ["1001"], text);
  });
  it("a escolha com o número da encomenda fecha-a", () => {
    for (const text of [
      "1001-A: please send the similar one in black, size L.",
      "*#1001-A* (RivaSylt IT)\nWe accept the similar item.\n\nThank you.",
      "#1001 yes, thank you",
      "1. #1002: when will it ship?\n2. Order #1001 (RivaSylt IT): please ship it in Nero.",
      "1001-A-1\n1001-A-2\nPlease use the second option",
      "#1001 Nero please",
      "1001 L please",
      "1001 M",
      "1001 we take it",
      "1001 number 2 please",
      "1001-A-1 and 1001-A-2: both in Nero",
      "1001 black",
      "1001: customer wants black",
      "For 1001 we take the khaki",
      "#1001-A-1 Nero\n#1001-A-2 Bianco",
      "*#1001-A* (RivaSylt IT)\nNero Bianco is fine.",
      "1001 don't send the khaki, send the black one",
      "#1001: the customer accepted the colour change. Please change it from Green to Blue.",
    ]) assert.deepEqual(open(ASK, us(text, at(10, 9))), [], text);
  });
  it("o título da secção seguinte da mensagem conjunta não apaga a escolha do ponto de cima", () => {
    const joint = (point: string) => us(`*URGENT*\n\n1. *#1001-A* (RivaSylt IT)\n${point}\n\n*Reminder: still waiting for your answer*\n\n2. *#1002* (RivaSylt IT)\nHas the parcel been returned?\n\nThank you.`, at(10, 9));
    assert.deepEqual(open(ASK, joint("Please send the black one.")), []);
    assert.deepEqual(open(ASK, joint("We are waiting for the customer to choose the colour.")), ["1001"]);
    assert.deepEqual(open(ASK, joint("Could you send photos of the black one?")), ["1001"]);
    assert.deepEqual(open(ASK, us("*#1001-A*\n*Black please*", at(10, 9))), []);
  });
  it("à mão, sem número, só quando há uma única pergunta recente", () => {
    for (const text of ["The expensive one please", "We choose this option", "Yes! It’s perfect! Thank you @~Mia", "We approve!! Thank you!", "Perfect"]) assert.deepEqual(open(ASK, us(text, at(10, 9))), [], text);
    const other = mia("1002-A\nout of stock, would you accept this similar item?", at(10, 4));
    assert.deepEqual(open(ASK, other, us("The expensive one please", at(10, 9))), ["1001", "1002"]);
    assert.deepEqual(open(ASK, us("The expensive one please", at(14, 9))), ["1001"]);
  });
  it("uma mensagem longa sem número, sobre outro assunto, não é a escolha", () => {
    const other = us("*Chinese New Year* (RivaSylt IT)\nWe will not buy stock. Do most of the products come from the same factory or from different ones?\nWe know that one collection can have products from several factories. A general answer that covers most of each collection is enough.\nWe would like the same colour and size options after the holidays.", at(11, 21));
    assert.deepEqual(open(AGAIN, other), ["1001"]);
  });
  it("um «ok» solto não conta se ela já falava de outra encomenda, nem um agradecimento", () => {
    assert.deepEqual(open(ASK, mia("#1002\nA redelivery fee applies, please confirm", at(10, 5)), us("Yes", at(10, 9))), ["1001"]);
    assert.deepEqual(open(ASK, us("Ok, thank you", at(10, 9))), ["1001"]);
  });
  it("também fecha quando ela diz que envia o semelhante, e reabre se voltar a perguntar", () => {
    const sent = mia("Alright, we will ship this similar item instead.", at(10, 13));
    assert.deepEqual(open(ASK, sent), []);
    assert.deepEqual(open(ASK, sent, AGAIN), ["1001"]);
  });
});

describe("a lista com uma pergunta por responder", () => {
  const now = at(20);
  const row = { kind: "lista_diaria", orderKeys: ["rivasylt-it#1001:A|", "rivasylt-it#1002:A|"], ref: listRef("2026-12-20", "rivasylt-it"), approvedHow: "politica", text: LIST };
  const run = (talk: Talk[], r = row) => checkBeforeSend(r, talk.filter((t) => !t.mia), now, () => "RivaSylt IT", itemChoices(talk));

  it("sai sem a encomenda, dez dias depois da pergunta, com o mesmo texto", () => {
    const r = run([ASK]);
    assert.ok(r.do === "encurtar");
    assert.equal(r.text, LIST.replace("1001-A-1\n1001-A-2\n", ""));
    assert.match(r.waiting[0], /^#1001: a Mia perguntou a 10\/12 /);
  });
  it("volta inteira quando a escolha é dada, mesmo que antes se tenha pedido para não enviar", () => {
    const stop = us("#1001: please do not ship it yet. We have not chosen the substitute item.", at(19));
    const pick = us("#1001: please send the similar one in black.", at(19, 9));
    assert.equal(run([ASK, stop, pick]).do, "enviar");
    assert.equal(run([ASK, stop]).do, "encurtar");
    assert.equal(stillStopped([stop], "1001", itemChoices([ASK, pick])), false);
  });
  it("um cancelamento com a escolha deixa-a de fora e a equipa sabe", () => {
    const both = us("#1001: please cancel 1001-A-2 and send 1001-A-1 in black.\nWe choose the similar one.", at(19));
    assert.deepEqual(keepOut("1001", [both], itemChoices([ASK, both])), { why: "#1001: pediu-se à Mia para não a enviar.", waiting: true });
  });
  it("se era a única, não sai nada e a equipa é avisada", () => {
    assert.equal(run([ASK], { ...row, orderKeys: [row.orderKeys[0]], text: "1001-A-1" }).do, "pedir_sim");
  });
  it("o aviso diz quais, desde quando e como voltam", () => {
    const why = keepOut("1001", [], itemChoices([ASK]))!.why;
    const text = nightlyAlert({ state: "pedida", message: "", waiting: [why] }, now);
    assert.ok(text.includes(why) && text.endsWith(WAITING_HOW));
    assert.ok(nightlyAlert({ state: "vazia", message: "", out: [why], waiting: [why] }, now).endsWith(WAITING_HOW));
    assert.ok(nightlyAlert({ state: "repetida", message: "", missing: [], waiting: [why] }, now).includes(why));
    assert.match(nightlyAlert({ state: "repetida", message: "", missing: ["1002-A-1"], waiting: [why] }, now), /1002-A-1[^]*#1001/);
    assert.equal(nightlyAlert({ state: "pedida", message: "", waiting: [] }, now), "");
  });
});
