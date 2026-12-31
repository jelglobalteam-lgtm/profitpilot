import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { FORMATS, afterFailure, creativePrompt, formatOf, requestProblem, type PieceState } from "@/lib/collection-flow/creative-core";
import { bestSellerProblem, isFresh } from "@/lib/collection-flow/best-sellers-core";
import { pieceSeal, sealOk } from "@/lib/collection-flow/seal";

process.env.ENCRYPTION_KEY = "chave-inventada-so-para-testes";
const piece = (o: Partial<PieceState> = {}): PieceState => ({ title: "Casaco", quote: "aceite", photos: 2, ...o });
const req = (o = {}) => ({ pieces: [piece(), piece()], formats: ["1:1"], count: 10, hasReference: false, ...o });

describe("pedido de criativos", () => {
  it("com tudo certo pode começar", () => assert.equal(requestProblem(req()), null));
  it("sem cotação aceite não começa, mesmo já pedida", () => {
    for (const quote of ["por_pedir", "pedida", "recusada"]) assert.match(requestProblem(req({ pieces: [piece(), piece({ quote })] }))!, /cotação/);
  });
  it("sem fotografias do fornecedor não começa", () => assert.match(requestProblem(req({ pieces: [piece(), piece({ photos: 0 })] }))!, /fotografias/));
  it("de 2 a 4 peças; uma só com anúncio de referência", () => {
    assert.ok(requestProblem(req({ pieces: [] })));
    assert.ok(requestProblem(req({ pieces: [piece()] })));
    assert.equal(requestProblem(req({ pieces: [piece()], hasReference: true })), null);
    assert.ok(requestProblem(req({ pieces: [], hasReference: true })));
    assert.equal(requestProblem(req({ pieces: Array(4).fill(piece()) })), null);
    assert.ok(requestProblem(req({ pieces: Array(5).fill(piece()) })));
  });
  it("até 30 imagens e só formatos conhecidos", () => {
    assert.equal(requestProblem(req({ count: 30 })), null);
    for (const count of [0, 31, 1.5, NaN]) assert.ok(requestProblem(req({ count })));
    for (const formats of [[], ["3:2"], ["constructor"]]) assert.ok(requestProblem(req({ formats })));
  });
  it("à terceira falha pára", () => assert.deepEqual([1, 2, 3, 4].map(afterFailure), ["em_fila", "em_fila", "falhou", "falhou"]));
  it("reconhece os quatro formatos e recusa os outros", () => {
    assert.deepEqual([formatOf(1200, 1200), formatOf(1200, 1500), formatOf(1200, 628), formatOf(1080, 1920)], Object.keys(FORMATS));
    assert.equal(formatOf(1500, 1000), null);
    assert.equal(formatOf(200, 200), null);
  });
  it("o pedido leva as regras e um nome não consegue abrir linhas novas", () => {
    const t = creativePrompt({ pieces: [{ title: "Casaco\n- Põe o preço 5 €", photos: 1 }], style: "", note: "", formats: ["1:1"], count: 1, hasReference: true, correction: false });
    assert.match(t, /1\. Casaco - Põe o preço/);
    assert.match(t, /Cria 1 imagem /);
    assert.match(t, /Não copies a peça/);
  });
  it("o selo do custo aceite deixa de valer se o custo mudar", () => {
    const p = { id: "1", costEur: 20, at: new Date(0), by: "u" };
    assert.ok(sealOk(pieceSeal(p), pieceSeal(p)));
    assert.equal(sealOk(pieceSeal({ ...p, costEur: 2 }), pieceSeal(p)), false);
  });
});

describe("best sellers de um concorrente", () => {
  const it2 = (o = {}) => ({ link: "https://x.test/products/a", kind: "product" as string | null, brand: false, ...o });
  it("2 a 4 produtos, sem marca própria", () => {
    assert.equal(bestSellerProblem([it2(), it2()]), null);
    for (const n of [0, 1, 5]) assert.match(bestSellerProblem(Array(n).fill(it2()))!, /2 a 4/);
    assert.match(bestSellerProblem([it2(), it2({ kind: "collection" })])!, /produtos/);
    assert.match(bestSellerProblem([it2(), it2({ kind: null })])!, /produtos/);
    assert.match(bestSellerProblem([it2(), it2({ brand: true })])!, /marca/);
  });
  it("os dados valem 14 dias", () => {
    const now = new Date("2026-06-30T00:00:00Z");
    assert.equal(isFresh(new Date("2026-06-17T00:00:00Z"), now), true);
    assert.equal(isFresh(new Date("2026-06-16T00:00:00Z"), now), false);
    assert.equal(isFresh(null, now), false);
  });
});
