import test from "node:test";
import assert from "node:assert/strict";
import { samePageTarget } from "@/lib/reopen-tab";

const here = { pathname: "/operacao/atendimento", search: "?tab=casos&store=abc" };

test("ligação para outra página: navegação normal", () => {
  assert.equal(samePageTarget("/operacao/whatsapp#mensagens", here), null);
});

test("ligação para a página aberta: muda o separador e mantém a loja escolhida", () => {
  assert.deepEqual(samePageTarget("/operacao/atendimento?tab=faturas", here), { url: "/operacao/atendimento?tab=faturas&store=abc", hash: "" });
});

test("mesmo separador outra vez: continua a ser um pedido, não é ignorado", () => {
  assert.deepEqual(samePageTarget("/operacao/atendimento?tab=casos", here), { url: "/operacao/atendimento?tab=casos&store=abc", hash: "" });
});

test("ligação para um bloco da página aberta", () => {
  assert.deepEqual(samePageTarget("/operacao/whatsapp#mensagens", { pathname: "/operacao/whatsapp", search: "" }), {
    url: "/operacao/whatsapp#mensagens",
    hash: "mensagens",
  });
});
