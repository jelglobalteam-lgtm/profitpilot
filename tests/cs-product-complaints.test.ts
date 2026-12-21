import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildProductComplaints,
  complaintCause,
  productKey,
  productName,
  sameProduct,
  type ComplaintCaseInput,
} from "@/lib/cs-product-complaints";

test("o motivo escrito pela rotina dá a causa da queixa", () => {
  assert.equal(complaintCause("Material sintético em vez de camurça, diferente do anunciado", "qualidade"), "material");
  assert.equal(complaintCause("Cor diferente da foto do site", "qualidade"), "fotos");
  assert.equal(complaintCause("Os 2 casacos L são demasiado pequenos", "devolucao"), "tamanho");
  assert.equal(complaintCause("Diz que pediu 2XL e a encomenda tem S", "troca_tamanho"), "tamanho");
  assert.equal(complaintCause("Costuras mal feitas e fecho partido", "qualidade"), "defeito");
  assert.equal(complaintCause("Não é do gosto dele", "devolucao"), "nao_gostou");
  assert.equal(complaintCause("Encomenda feita por engano", "devolucao"), "nao_produto");
  assert.equal(complaintCause("Entrega prevista e ainda não recebeu", "troca_tamanho"), "nao_produto");
  assert.equal(complaintCause("Pré-compra: dúvida de tamanho do giubbotto em pelle", "troca_tamanho"), "nao_produto");
  assert.equal(complaintCause("", "troca_tamanho"), "tamanho");
  assert.equal(complaintCause(null, "devolucao"), "sem_motivo");
});

test("o nome do produto junta variantes e encontra as vendas", () => {
  assert.equal(productName("2x Modelo A Giacca in Pelle Scamosciata Brown L"), "Modelo A Giacca in Pelle Scamosciata Brown L");
  assert.equal(productName("Modelo B | Cappotto in Suede con Collo Alto, Marrone / L"), "Modelo B | Cappotto in Suede con Collo Alto");
  assert.ok(sameProduct(productKey("Modelo B Cappotto in Suede"), productKey("Modelo B | Cappotto in Suede con Collo Alto")));
  assert.ok(!sameProduct(productKey("Modelo B"), productKey("Modelo B | Scarpe Oxford")));
});

const base = (over: Partial<ComplaintCaseInput>): ComplaintCaseInput => ({
  id: Math.random().toString(36).slice(2),
  store: "loja-a",
  issueType: "qualidade",
  items: "Modelo A - Giacca in Pelle Scamosciata (Brown / M)",
  complaintReason: "Material sintético",
  orderNumber: "",
  status: "resolvido",
  ageDays: 2,
  openedAt: "2026-01-01T00:00:00Z",
  images: [],
  paidAmount: 0,
  ...over,
});

test("taxa sobre as vendas, causa principal, custo e risco", () => {
  const cases = [
    base({ paidAmount: 10 }),
    base({ complaintReason: "Material não é camurça", paidAmount: 5.5 }),
    base({ issueType: "troca_tamanho", complaintReason: "" }),
    base({ issueType: "devolucao", complaintReason: "Encomenda feita por engano", ageDays: 20 }),
    base({ issueType: "rastreio", complaintReason: "Onde está?" }),
    base({ items: "Outro Produto Qualquer Aqui", ageDays: 60, images: [{ id: "f1", name: "x" }] }),
  ];
  const rows = buildProductComplaints(cases, [
    { title: "Modelo A - Giacca in Pelle Scamosciata", units: 30 },
    { title: "Sem queixas", units: 99 },
  ]);
  assert.equal(rows.length, 2);
  const a = rows[0];
  assert.equal(a.total, 4);
  assert.equal(a.week, 3);
  assert.equal(a.risk, true);
  assert.equal(a.productComplaints, 3);
  assert.equal(a.sold, 30);
  assert.equal(a.rate, 10);
  assert.equal(a.mainCause, "material");
  assert.equal(a.paid, 15.5);
  assert.deepEqual(a.weekly.slice(-3), [1, 0, 3]);
  const b = rows[1];
  assert.equal(b.sold, null);
  assert.equal(b.rate, null);
  assert.equal(b.weekly.reduce((s, n) => s + n, 0), 0);
  assert.equal(b.photos.length, 1);
});

test("queixas vagas de qualidade não passam por defeito", () => {
  assert.equal(complaintCause("Quer devolver: a qualidade do artigo não correspondeu às expectativas", "devolucao"), "nao_gostou");
  assert.equal(complaintCause("Diz que o blazer é muito mal feito, péssima compra", "qualidade"), "defeito");
  assert.equal(complaintCause("Alteração de tamanho (engano do cliente)", "troca_tamanho"), "nao_produto");
});

test("\"sem defeito\" não conta como defeito", () => {
  assert.equal(complaintCause("Não gosta do artigo (sem defeito indicado)", "devolucao"), "nao_gostou");
});
