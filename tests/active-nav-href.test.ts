import { test } from "node:test";
import assert from "node:assert/strict";
import { activeNavHref } from "../src/lib/nav.ts";

const hrefs = ["/operacao", "/operacao/tarefas", "/operacao/atendimento", "/dashboard"];

test("acende só o item mais específico", () => {
  assert.equal(activeNavHref("/operacao/atendimento", hrefs), "/operacao/atendimento");
  assert.equal(activeNavHref("/operacao/tarefas/abc", hrefs), "/operacao/tarefas");
  assert.equal(activeNavHref("/operacao", hrefs), "/operacao");
});

test("uma página da Operação fora do menu acende «Hoje»", () => {
  assert.equal(activeNavHref("/operacao/controlo", hrefs), "/operacao");
});

test("não confunde prefixos de palavras", () => {
  assert.equal(activeNavHref("/dashboards", hrefs), null);
});
