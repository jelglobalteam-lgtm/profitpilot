import assert from "node:assert/strict";
import { describe, it } from "node:test";
import type { CsMiaMessageView } from "../src/lib/cs-types.ts";
import { buildJoint, costHeld, isJoinable, isUrgentAsk, jointGroups, jointItems, openPoints, repeatedOrders, splitPoints } from "../src/lib/mia-joint-message.ts";
import { citedOrders } from "../src/lib/mia-review-core.ts";
import { isJoined, joinedInto } from "../src/lib/whatsapp-outbox-limits.ts";

const ask = (id: string, textEn: string, textPt: string, over: Partial<CsMiaMessageView> = {}): CsMiaMessageView => ({
  id, direction: "pergunta", status: "rascunho", caseId: null, textEn, textPt, reply: "", followUp: "", sentCount: 0, reviewed: true,
  replyReviewed: null, createdAt: "2026-12-20T10:00:00.000Z", updatedAt: "2026-12-20T10:00:00.000Z", ...over,
});
const row = (id: string, text: string, textPt: string, over = {}) => ({
  id, status: "por_aprovar", kind: "", text, textPt, createdAt: "2026-12-21T10:00:00.000Z", reason: "", miaMessageIds: [] as string[], ...over,
});
const none = { fresh: [], reminders: [] };

const question = ask("q", "Order #9001 (Loja Teste). Has it left the warehouse?", "Encomenda #9001 (Loja Teste). Já saiu do armazém?");
const swap = ask("s", "Order #9002 (Loja Teste). Please change part 9002-B to Verde / XL.", "Encomenda #9002 (Loja Teste). Troque a parte 9002-B por Verde / XL.", { createdAt: "2026-12-21T10:00:00.000Z" });
const old = ask("l", "Order #9003 (Loja Teste). Any news?", "Encomenda #9003 (Loja Teste). Há novidades?", { status: "enviada" });
const list = row("f1", "All orders below are Loja Teste.\n\n1. #9004. Where is it?\n\n*Returned*\n\n2. #9005. Please keep it.", "As encomendas abaixo são da Loja Teste.\n\n1. #9004. Onde está?\n\n*Devolvidas*\n\n2. #9005. Guarde-a.", { miaMessageIds: ["x"] });
const single = row("f2", "Hi Mia, #9006: could you check\nthe balance? Thank you.", "Olá Mia, #9006: pode verificar\no saldo? Obrigado.");

describe("mensagem única à Mia", () => {
  it("o que aceita um custo nunca vai na mensagem única", () => {
    const paid = row("f9", "#9007: €7.50 is fine.", "#9007: 7,50 € está bem.", { cost: { maxEur: 7.5 } });
    const loose = row("f8", "#9008: we accept the fee.", "#9008: aceitamos a taxa.");
    const draft = ask("c", "Order #9009. We confirm the redelivery.", "Encomenda #9009. Confirmamos a nova entrega.");
    assert.deepEqual([isJoinable(paid), isJoinable(loose)], [false, false]);
    const plan = { fresh: [question, draft], reminders: [] };
    assert.deepEqual(jointItems(plan, [paid, loose]).map((i) => i.id), ["q"]);
    assert.deepEqual(costHeld(plan).map((m) => m.id), ["c"]);
  });
  it("junta tudo em pontos seguidos: urgentes, lista da fila, outros pedidos e lembretes", () => {
    const j = buildJoint(jointItems({ fresh: [question, swap], reminders: [old] }, [single, list]));
    assert.equal(
      j.text,
      [
        "*URGENT*",
        "1. *#9002* (Loja Teste)\nPlease change part 9002-B to Verde / XL.",
        "All orders in points 2 to 3 are Loja Teste.\n\n2. #9004. Where is it?\n\n*Returned*\n\n3. #9005. Please keep it.",
        "*Other requests*",
        "4. *#9001* (Loja Teste)\nHas it left the warehouse?",
        "5. #9006: could you check\nthe balance?",
        "*Reminder: still waiting for your answer*",
        "6. *#9003* (Loja Teste)\nAny news?",
        "Thank you.",
      ].join("\n\n"),
    );
    assert.match(j.textPt, /As encomendas dos pontos 2 a 3 são da Loja Teste\./);
    const numbers = (t: string) => splitPoints(t).map((p) => [p.n, p.text.match(/#\d+/)?.[0]]);
    assert.deepEqual(numbers(j.textPt), numbers(j.text));
    assert.deepEqual(j.outboxIds, ["f1", "f2"]);
    assert.deepEqual([...j.miaIds].sort(), ["l", "q", "s", "x"]);
    assert.equal(j.left, 0);
  });

  const label = (id: string, order: string, over: Partial<CsMiaMessageView> = {}, store = "RivaSylt IT") =>
    ask(id, `Order #${order}-A (${store}), tracking TEST${order}0001CN. Only label information since 24/12. Has the parcel left the warehouse? If not, when will it ship?`, `Encomenda #${order}-A (${store}), rastreio TEST${order}0001CN. Só informação da etiqueta desde 24/12. O pacote já saiu do armazém? Se não, quando sai?`, over);
  const other = ask("o", "Order #1003 (Essenza Vera). Which carrier?", "Encomenda #1003 (Essenza Vera). Que transportadora?");
  it("os pacotes só com etiqueta vão num ponto, com a lista, e cada pedido continua a contar", () => {
    const j = buildJoint(jointItems({ fresh: [label("a", "1001"), other, label("b", "1002")], reminders: [] }, []));
    assert.equal(
      j.text,
      [
        "1. These parcels only have label information. Have they left the warehouse? If not, when will each one ship?\n*#1001-A* (RivaSylt IT), tracking TEST10010001CN, label since 24/12\n*#1002-A* (RivaSylt IT), tracking TEST10020001CN, label since 24/12",
        "2. *#1003* (Essenza Vera)\nWhich carrier?",
        "Thank you.",
      ].join("\n\n"),
    );
    assert.deepEqual([...j.miaIds].sort(), ["a", "b", "o"]);
    assert.equal(splitPoints(j.textPt).length, 2);
    // Cada encomenda liga-se à sua loja, e não à do ponto seguinte.
    assert.deepEqual(citedOrders(j.text).map((c) => `${c.order} ${c.store}`).sort(), ["1001 rivasylt-it", "1002 rivasylt-it", "1003 essenza-vera"]);
    const open = openPoints([{ id: "w", text: j.text, textPt: j.textPt, sentAt: "2026-12-30T10:00:00Z" }], [{ at: "2026-12-30T12:00:00Z", text: "#1001 shipped. #1003 yes." }]);
    assert.deepEqual(open.map((p) => p.orders), [["1002"]]);
  });
  it("se só houver essa pergunta não leva número, e um pacote sozinho fica como era", () => {
    assert.match(buildJoint(jointItems({ fresh: [label("a", "1001"), label("b", "1002")], reminders: [] }, [])).textPt, /^Estes pacotes só têm/);
    assert.match(buildJoint(jointItems({ fresh: [label("a", "1001")], reminders: [] }, [])).text, /^\*#1001-A\* \(RivaSylt IT\)\nTracking/);
  });
  it("duas peças no mesmo pacote ficam na mesma linha", () => {
    const two = ask("t", "Order #1001-A and 1001-B (RivaSylt IT), tracking TEST10010001CN. Any news?", "Encomenda #1001-A e 1001-B (RivaSylt IT), rastreio TEST10010001CN. Há novidades?");
    const j = buildJoint(jointItems({ fresh: [two], reminders: [] }, []));
    assert.match(j.text, /^\*#1001-A and 1001-B\* \(RivaSylt IT\)\nTracking/);
    assert.match(j.textPt, /^\*#1001-A e 1001-B\* \(RivaSylt IT\)\nRastreio/);
  });
  it("os lembretes juntam-se entre si, sem se misturarem com as perguntas novas", () => {
    const sent = { status: "enviada" as const };
    const t = buildJoint(jointItems({ fresh: [label("a", "1001")], reminders: [label("b", "1002", sent), label("c", "1003", sent)] }, [])).text;
    assert.match(t, /^1\. \*#1001-A\*[\s\S]*\*Reminder[^\n]*\*\n\n2\. These parcels[^\n]*\n\*#1002-A\*[^\n]*\n\*#1003-A\*/);
  });

  it("dois pontos a seguir à loja não ficam soltos no início da linha", () => {
    const m = ask("c", "Order #9007 (Loja Teste): which carrier?", "Encomenda #9007 (Loja Teste): que transportadora?");
    assert.equal(buildJoint(jointItems({ fresh: [m], reminders: [] }, [])).textPt, "*#9007* (Loja Teste)\nQue transportadora?\n\nObrigado.");
  });

  it("uma só mensagem da fila segue tal como foi pedida", () => {
    const j = buildJoint(jointItems(none, [list]));
    assert.deepEqual([j.text, j.textPt], [list.text, list.textPt]);
  });

  it("um só pedido vai sem número nem título; um só lembrete diz que é lembrete", () => {
    assert.equal(buildJoint(jointItems({ fresh: [swap], reminders: [] }, [])).text, "*#9002* (Loja Teste)\nPlease change part 9002-B to Verde / XL.\n\nThank you.");
    assert.match(buildJoint(jointItems({ fresh: [], reminders: [old] }, [])).text, /^\*Reminder: still waiting for your answer\*\n\n\*#9003\*/);
  });

  it("o que fica de fora não vai no texto nem na lista do que se aprova", () => {
    const items = jointItems({ fresh: [question, swap], reminders: [] }, [single]);
    const j = buildJoint(items, new Set(["m:q", "f:f2"]));
    assert.deepEqual([j.keys, j.miaIds, j.outboxIds], [["m:q", "f:f2"], ["q"], ["f2"]]);
    assert.doesNotMatch(j.text + j.textPt, /9002/);
    assert.equal(buildJoint(items, new Set()).text, "");
  });

  it("o que não cabe no limite fica para a seguinte, e o que cabe depois dele ainda vai", () => {
    const big = (n: number) => ask(`b${n}`, `Order #${n}: ${"x".repeat(1800)}`, `Encomenda #${n}`);
    const j = buildJoint(jointItems({ fresh: [big(9011), big(9012), question], reminders: [] }, []));
    assert.deepEqual([j.keys, j.left], [["m:b9011", "m:q"], 1]);
    assert.ok(j.text.length <= 3000);
  });

  it("ficam à parte o envio junto, o que já foi aprovado e o que não tem os mesmos pontos nas duas línguas", () => {
    assert.equal(isJoinable(single), true);
    assert.equal(isJoinable({ ...single, kind: "envio_junto" }), false);
    assert.equal(isJoinable({ ...single, status: "aprovada" }), false);
    assert.equal(isJoinable({ ...list, textPt: "Um só ponto." }), false);
  });

  it("notas internas nunca vão no texto, e um pedido só com notas fica de fora", () => {
    const note = ask("n", "PrimeFlow quote not read in this run.", "Cotação não lida nesta execução.");
    const j = buildJoint(jointItems({ fresh: [question, note], reminders: [] }, []));
    assert.deepEqual([j.keys, j.left], [["m:q"], 1]);
  });

  it("morada e dados de entrega ficam por baixo do ponto", () => {
    const a = ask("a", "Hi Mia, Order #9008 (Loja Teste), tracking 4PX000. Can the carrier try again? Example Co, Via Roma 3, 42015 Town (RE), Italy. Phone: +39 000. Thank you.", "Encomenda #9008.");
    assert.match(buildJoint(jointItems({ fresh: [a], reminders: [] }, [])).text, /^\*#9008\* \(Loja Teste\)\nTracking 4PX000\.\nCan the carrier try again\?\nDelivery details:\nExample Co, Via Roma 3, 42015 Town \(RE\), Italy\.\nPhone: \+39 000\./);
  });

  it("a letra da parte fica junto do número, nas duas línguas", () => {
    const a = ask("p", "Order #9009-A (Loja Teste), last mile TESTE1. Any news?", "Encomenda #9009-A-2 (Loja Teste), última milha TESTE1. Há novidades?");
    const j = buildJoint(jointItems({ fresh: [a], reminders: [] }, []));
    assert.match(j.text, /^\*#9009-A\* \(Loja Teste\)\nLast mile TESTE1\./);
    assert.match(j.textPt, /^\*#9009-A-2\* \(Loja Teste\)\nÚltima milha TESTE1\./);
  });

  it("uma abreviatura não parte a morada ao meio", () => {
    const a = ask("v", "Order #9008 (Loja Teste). Can you deliver again? Address: Contrada Prova snc (fraz. Santa Prova), 00000 Town (RE), Italy.", "Encomenda #9008.");
    assert.match(buildJoint(jointItems({ fresh: [a], reminders: [] }, [])).text, /\(fraz\. Santa Prova\), 00000 Town/);
  });

  describe("uma morada nunca se parte", () => {
    const point = (textEn: string, textPt = "Encomenda #1001.") => buildJoint(jointItems({ fresh: [ask("w", textEn, textPt)], reminders: [] }, []));
    const ADDRESSES = [
      "Viale N. Prova 61, 00000 Town (RE), Italy",
      "Via S. Prova 3, 00000 Town (RE), Italy",
      "Via G. B. Prova 3, 00000 Town (RE), Italy",
      "Str. Prova 5, 00000 Town (RE), Italy",
      "Via Prova n. 12, Int. 4, Sc. B, 00000 Town (RE), Italy",
      "Via Prova 12. Interno 4. 00000 Town (RE), Italy",
      "P.zza Prova 1, 00000 Town (RE), Italy",
      "F.lli Prova S.r.l., Via Prova 1, 00000 Town (RE), Italy",
      "Strada Prov. 12, Loc. Prova, 00000 Town (RE), Italy",
      "C.da Prova snc, Fraz. Santa Prova, 00000 Town (RE), Italy",
      "Largo Dott. Ing. Prova 2, 00000 Town (RE), Italy",
      "Viale Zzz. Prova 7, 00000 Town (RE), Italy",
      "Apt. 5, 10 St. Example Road, Town, United Kingdom",
      "Hauptstr. 5, 00000 Town, Germany",
      "Via Mons. Prova 3, 00000 Town (RE), Italy",
      "Cond. Prova, Isol. 4, 00000 Town (RE), Italy",
    ];
    it("no meio de uma frase, com rótulo ou sozinha", () => {
      for (const a of ADDRESSES)
        for (const t of [`The address is right. It is ${a}. Can it be delivered again?`, `Can it be delivered again? Address: ${a}. If there is a fee, tell us first.`, `Can it be delivered again? ${a}. Thank you.`, `Please deliver to ${a}. Any news?`]) {
          const { text } = point(`Order #1001 (Loja Teste), tracking TESTE1. ${t}`);
          assert.ok(text.includes(a), `${t}\n=>\n${text}`);
          assert.match(text, /Can it be delivered again\?|Any news\?/);
        }
    });
    it("no próprio início do pedido, antes de haver outra frase", () => {
      for (const a of ADDRESSES) assert.ok(point(`Order #1001 (Loja Teste): please deliver to ${a}. Any news?`).text.includes(a), a);
    });
    it("a frase corrida fica onde foi escrita, nas duas línguas", () => {
      const j = point(
        "Order #1001-A (Loja Teste), tracking TESTE1: the customer has confirmed the address. It is Viale N. Prova 61, 00000 Town (RE), Italy. The number is right. Can it be delivered again?",
        "Encomenda #1001-A (Loja Teste), rastreio TESTE1: o cliente confirmou a morada. É Viale N. Prova 61, 00000 Town (RE), Itália. O número está certo. Pode ser entregue de novo?",
      );
      assert.equal(j.text, "*#1001-A* (Loja Teste)\nTracking TESTE1: the customer has confirmed the address.\nIt is Viale N. Prova 61, 00000 Town (RE), Italy. The number is right. Can it be delivered again?\n\nThank you.");
      assert.match(j.textPt, /\nÉ Viale N\. Prova 61, 00000 Town \(RE\), Itália\. O número está certo\./);
    });
    it("se não se vê onde a morada acaba, o pedido não muda de ordem", () => {
      const t = "Address: Via Prova 3. Can the carrier try again? Please confirm.";
      assert.ok(point(`Order #1001 (Loja Teste). ${t}`).text.includes(t));
    });
    it("um pedido com a morada dentro não vai para os dados de entrega", () => {
      assert.doesNotMatch(point("Order #1001 (Loja Teste). Send it again to Via Prova 3, 00000 Town, Italy. Thank you.").text, /Delivery details/);
      assert.doesNotMatch(point("Order #1001 (Loja Teste). Address: Via Prova 3, 00000 Town, Italy.\nCan you send it again?").text, /Delivery details/);
    });
    it("tirar uma nota interna não deixa restos nem leva o pedido", () => {
      assert.equal(point("Order #1001 (Loja Teste). The routine saw Via Prova n. 12 as wrong. Can you retry?").text, "*#1001* (Loja Teste)\nCan you retry?\n\nThank you.");
      assert.match(point("Order #1001 (Loja Teste). Please ship 1001-A. Quote not read in this run.").text, /Please ship 1001-A\.\n\nThank you\.$/);
    });
    it("uma linha numerada não se confunde com os pontos da mensagem", () => {
      assert.match(point("Order #1001 (Loja Teste). Address:\nVia Prova 3\n2. Stock\n00000 Town, Italy").text, /\nVia Prova 3 2\. Stock\n00000 Town, Italy/);
    });
    it("escrita linha a linha, fica linha a linha", () => {
      const t = "Example Co\nVia N. Prova 3\n00000 Town (RE), Italy\nPhone: +39 000\nPlease send us the new tracking.";
      assert.ok(point(`Order #1001 (Loja Teste). Can it be delivered here?\n${t}`).text.includes(`Can it be delivered here?\n${t}`));
    });
  });

  it("o que fala de dinheiro vai numa mensagem e as perguntas noutra, sem perder nenhum pedido", () => {
    const cost = ask("c", "Order #9010 (Loja Teste). Can it still be changed? Tell us the cost first.", "Encomenda #9010 (Loja Teste). Ainda se pode trocar? Diga-nos primeiro o custo.");
    const ready = ask("r", "The list will have the orders that are fully paid and ready to ship.", "A lista terá as encomendas pagas por inteiro e prontas a seguir.");
    const items = jointItems({ fresh: [question, cost, ready], reminders: [old] }, [single, { ...single, id: "f9", text: "#9011: please check", category: "reembolso" }]);
    const groups = jointGroups(items);
    assert.deepEqual(groups.map((g) => [g.money, g.items.map((i) => i.key).sort()]), [
      [true, ["f:f2", "f:f9", "m:c"]],
      [false, ["m:l", "m:q", "m:r"]],
    ]);
    assert.equal(groups.flatMap((g) => g.items).length, items.length);
    assert.deepEqual(jointGroups([]), []);
  });

  it("avisa quando a mesma encomenda está em dois pedidos", () => {
    const twice = row("f3", "#9001: invoice question", "#9001: fatura");
    assert.deepEqual(repeatedOrders(jointItems({ fresh: [question, swap], reminders: [] }, [twice])), ["9001"]);
  });

  it("urgente é o que perde o efeito se a Mia só vir depois", () => {
    for (const t of ["Can the carrier correct the address?", "Please cancel 9001-B.", "Is it still possible?", "Can it be changed before the parcel leaves?", "Please do not destroy them."]) assert.equal(isUrgentAsk(t), true, t);
    for (const t of ["Has it left the warehouse?", "What is the resend cost?", "The tracking has not changed since 17/12."]) assert.equal(isUrgentAsk(t), false, t);
  });

  it("reconhece as mensagens que seguiram dentro da mensagem única", () => {
    const id = "a".repeat(24);
    assert.equal(isJoined({ status: "cancelada", error: joinedInto(id) }), true);
    assert.equal(isJoined({ status: "por_aprovar", error: joinedInto(id) }), false);
    assert.equal(isJoined({ status: "cancelada", error: "Retirada da fila por Chefe: Junta numa só mensagem" }), false);
  });
});

describe("pontos sem resposta da Mia", () => {
  const sent = { id: "a", sentAt: "2026-12-21T10:00:00.000Z", text: "1. #9001. Has it left?\n\n*Returned*\n\n2. #9002 and #9003. Resend cost?\n\n3. What about the size chart?", textPt: "1. #9001. Já saiu?\n\n*Devolvidas*\n\n2. #9002 e #9003. Preço do reenvio?\n\n3. E a tabela?" };
  const open = (replies: { at: string; text: string }[], more: (typeof sent)[] = []) => openPoints([sent, ...more], replies).map((p) => [p.messageId, p.n, p.orders]);

  it("mostra só os pontos de que ela não falou depois do envio", () => {
    assert.deepEqual(open([]), [["a", 1, ["9001"]], ["a", 2, ["9002", "9003"]]]);
    assert.deepEqual(open([{ at: "2026-12-21T12:00:00.000Z", text: "#9001：shipped\n#9002: 5 EUR" }]), [["a", 2, ["9003"]]]);
    assert.deepEqual(open([{ at: "2026-12-21T09:00:00.000Z", text: "#9001 shipped" }]).length, 2);
  });

  it("uma fatura que cita a encomenda não é uma resposta", () => {
    assert.equal(open([{ at: "2026-12-21T12:00:00.000Z", text: "Total Amount: 5 (FEE #9001)\nInvoice Number: X1" }]).length, 2);
  });

  it("um pedido repetido conta só na mensagem mais recente, e o texto é o português", () => {
    const again = { id: "b", sentAt: "2026-12-22T10:00:00.000Z", text: "#9001. Any news?", textPt: "#9001. Novidades?" };
    assert.deepEqual(open([], [again]), [["b", null, ["9001"]], ["a", 2, ["9002", "9003"]]]);
    assert.equal(openPoints([sent], [])[1].text, "#9002 e #9003. Preço do reenvio?");
  });
});
