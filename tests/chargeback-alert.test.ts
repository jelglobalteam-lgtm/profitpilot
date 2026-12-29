import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { alertText, canonicalJson, disputeOf, matchAlert, parseAlert, searchRange, signatureOk, type AlertOrder } from "../src/lib/chargeback-alert-core.ts";
import { outboxRoutine } from "../src/lib/automations-core.ts";

// Valores inventados.
const payload = (over: Record<string, unknown> = {}) => ({
  event_type: "alert.created",
  event_id: "ALRT-1",
  alert_id: "ALRT-1",
  alert_service: "ethoca",
  amount: "80.00",
  currency: "EUR",
  converted_amount: null,
  converted_currency: null,
  transaction_timestamp: "2026-03-10T00:00:00Z",
  alert_timestamp: "2026-03-20T10:30:00Z",
  card_last4: "0042",
  transaction_id: [],
  ...over,
});
const alert = (over = {}) => parseAlert(payload(over))!;
const charge = (amount: number, cardEnd = "7742", ids: string[] = []) => ({ ids, amount, cardEnd });
const order = (name: string, charges: AlertOrder["charges"], over: Partial<AlertOrder> = {}): AlertOrder => ({
  id: `gid://shopify/Order/${name.slice(1)}`, name, currency: "EUR", refunded: 0, dispute: "", charges, ...over,
});
const now = new Date("2026-03-20T11:00:00Z");
const text = (a = alert(), orders: AlertOrder[] = [], at = now) => alertText(a, matchAlert(a, orders), at);

describe("assinatura do Chargeback.io", () => {
  const sign = (s: string) => createHmac("sha256", "chave-inventada").update(s, "utf8").digest("hex");
  const p = { b: ["x", null], a: { d: true, c: "Itália" } };
  const raw = JSON.stringify(p, null, 1);
  it("ordena as chaves e tira os espaços", () => assert.equal(canonicalJson(p), '{"a":{"c":"Itália","d":true},"b":["x",null]}'));
  it("aceita as formas dos exemplos deles, com os acentos diretos ou como \\uXXXX", () => {
    assert.ok(signatureOk(raw, p, sign('{"a":{"c":"Itália","d":true},"b":["x",null]}'), "chave-inventada"));
    assert.ok(signatureOk(raw, p, sign('{"a":{"c":"It\\u00e1lia","d":true},"b":["x",null]}'), "chave-inventada"));
  });
  it("recusa outra chave, outro conteúdo, chave vazia ou assinatura em falta", () => {
    const good = sign(canonicalJson(p));
    assert.equal(signatureOk(raw, p, good, "outra"), false);
    assert.equal(signatureOk("{}", {}, good, "chave-inventada"), false);
    assert.equal(signatureOk(raw, p, createHmac("sha256", "").update(canonicalJson(p)).digest("hex"), ""), false);
    for (const s of [null, "", "abc", "z".repeat(64)]) assert.equal(signatureOk(raw, p, s, "chave-inventada"), false);
  });
});

describe("procurar a encomenda do alerta", () => {
  it("vê o dia da compra, o anterior e o seguinte", () => {
    const r = searchRange(new Date("2026-03-10T15:00:00Z"));
    assert.equal(r.from.toISOString(), "2026-03-09T00:00:00.000Z");
    assert.equal(r.to.toISOString(), "2026-03-11T23:59:59.000Z");
  });
  it("soma as cobranças de uma encomenda com venda extra", () => {
    const m = matchAlert(alert(), [order("#1001", [charge(55.5), charge(24.5)]), order("#1002", [charge(79.99)])]);
    assert.equal(m?.sure, "provavel");
    assert.deepEqual(m?.orders.map((o) => o.name), ["#1001"]);
  });
  it("também liga pela cobrança sozinha", () => assert.equal(matchAlert(alert({ amount: "24.50" }), [order("#1001", [charge(55.5), charge(24.5)])])?.orders[0]?.name, "#1001"));
  it("entre valores iguais, escolhe pelo fim do cartão; sem ele, mostra as duas", () => {
    const two = [order("#1001", [charge(80, "1111")]), order("#1002", [charge(80)])];
    assert.deepEqual(matchAlert(alert(), two)?.orders.map((o) => o.name), ["#1002"]);
    const m = matchAlert(alert({ card_last4: "" }), two);
    assert.equal(m?.sure, "possivel");
    assert.equal(m?.orders.length, 2);
  });
  it("a referência do pagamento vale mais do que o valor", () => {
    const m = matchAlert(alert({ transaction_id: ["ch_inventado"] }), [order("#1001", [charge(80)]), order("#1002", [charge(30, "1111", ["ch_inventado"])])]);
    assert.equal(m?.sure, "certa");
    assert.deepEqual(m?.orders.map((o) => o.name), ["#1002"]);
  });
  it("não mistura moedas, mas usa o valor convertido", () => {
    const usd = { amount: "90.00", currency: "USD" };
    assert.equal(matchAlert(alert({ ...usd, amount: "80.00" }), [order("#1001", [charge(80)])]), null);
    assert.equal(matchAlert(alert({ ...usd, converted_amount: "80.00", converted_currency: "EUR" }), [order("#1001", [charge(80)])])?.orders.length, 1);
  });
  it("um alerta sem número não serve", () => assert.equal(parseAlert({ amount: "1" }), null));
});

describe("mensagem para o grupo", () => {
  it("diz o valor, a encomenda, as cobranças e o prazo em hora de Lisboa", () =>
    assert.equal(
      text(alert(), [order("#1001", [charge(55.5), charge(24.5)])]),
      [
        "Alerta de estorno na RivaSylt (Chargeback.io): 80,00 €, compra de 10/03.",
        "Deve ser a encomenda #1001: o valor, a data e os dois últimos algarismos do cartão batem certo.",
        "Foi paga em 2 cobranças: 55,50 € e 24,50 €.",
        "Prazo para o reembolso travar o estorno: 21/03 às 10:30. Antes de reembolsar, ver no Shopify se o Chargeback.io já devolveu.",
        "Alerta ALRT-1: https://app.chargeback.io",
      ].join("\n"),
    ));
  it("no verão a hora de Lisboa tem mais uma", () => assert.match(text(alert({ alert_timestamp: "2026-07-20T10:30:00Z" }), [], new Date("2026-07-20T11:00:00Z")), /21\/07 às 11:30/));
  it("a CDRN dá 72 horas; um serviço sem prazo conhecido não leva um inventado", () => {
    assert.match(text(alert({ alert_service: "cdrn" })), /23\/03 às 10:30/);
    assert.match(text(alert({ alert_service: "rdr" })), /não traz prazo/);
    assert.match(text(alert({ alert_timestamp: null })), /não traz prazo/);
  });
  it("se chegar tarde, diz que o prazo já acabou", () => assert.match(text(alert(), [], new Date("2026-03-21T10:30:00Z")), /acabou a 21\/03 às 10:30/));
  it("já devolvida: não pede reembolso; em parte: diz quanto", () => {
    const t = text(alert(), [order("#1001", [charge(80)], { refunded: 80 })]);
    assert.match(t, /A #1001 já está toda devolvida/);
    assert.doesNotMatch(t, /Prazo/);
    assert.match(text(alert(), [order("#1001", [charge(80)], { refunded: 10 })]), /A #1001 já tem 10,00 € devolvidos\.\nPrazo/);
  });
  it("avisa quando já há estorno, para não pagar duas vezes", () => {
    assert.match(text(alert(), [order("#1001", [charge(80)], { dispute: "aberto" })]), /não reembolsar sem o ver primeiro\.\nPrazo/);
    const lost = text(alert(), [order("#1001", [charge(80)], { dispute: "perdido" })]);
    assert.match(lost, /o banco já levou o dinheiro/);
    assert.doesNotMatch(lost, /Prazo/);
    // Com duas cobranças, o estorno perdido pode ser da outra: o prazo mantém-se.
    assert.match(text(alert({ amount: "55.50" }), [order("#1001", [charge(55.5), charge(24.5)], { dispute: "perdido" })]), /pode ser de outra cobrança.*\nPrazo/);
    // Encomenda por confirmar, já devolvida: a certa pode ser outra, e o prazo mantém-se.
    assert.match(text(alert(), [order("#1001", [charge(80, "1111")], { refunded: 80 })]), /já está toda devolvida.*\nPrazo/);
    assert.deepEqual([[], ["WON"], ["LOST"], ["ACCEPTED"], ["WON", "UNDER_REVIEW"], ["NOVO"]].map(disputeOf), ["", "", "perdido", "perdido", "aberto", "aberto"]);
  });
  it("com várias possíveis, diz o estado de cada uma", () => {
    const t = text(alert({ card_last4: "" }), [order("#1001", [charge(80)], { refunded: 80 }), order("#1002", [charge(80)])]);
    assert.match(t, /Pode ser a #1001 ou a #1002.*\nA #1001 já está toda devolvida no Shopify\.\nPrazo/);
  });
  it("uma encomenda do mesmo valor sem cartão no Shopify não se esconde", () =>
    assert.match(text(alert(), [order("#1001", [charge(80)]), order("#1002", [charge(80, "")])]), /Pode ser a #1001 ou a #1002/));
  it("com dúvida, pede para confirmar; sem encomenda ou sem Shopify, avisa na mesma", () => {
    assert.match(text(alert({ card_last4: "" }), [order("#1001", [charge(80)]), order("#1002", [charge(80)]), order("#1003", [charge(80)])]), /Pode ser a #1001, #1002 ou a #1003/);
    assert.match(text(alert(), [order("#1001", [charge(80, "1111")])]), /o cartão não a confirma/);
    assert.match(text(), /Não encontrei/);
    assert.match(alertText(alert(), "falhou", now), /Não consegui procurar/);
  });
  it("dois alertas do mesmo valor dão mensagens diferentes: a fila recusa textos iguais", () => assert.notEqual(text(), text(alert({ alert_id: "ALRT-2" }))));
  it("tem o seu próprio botão de parar", () => assert.equal(outboxRoutine("equipa", "estorno"), "equipa_estornos"));
});
