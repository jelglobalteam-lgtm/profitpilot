import assert from "node:assert/strict";
import { test } from "node:test";
import { ensureIndexes, indexKey, type DoneStore } from "@/lib/db-indexes";

const model = (modelName: string, indexes: unknown[], createIndexes = async (): Promise<unknown> => undefined) => ({ modelName, collection: { name: modelName.toLowerCase() }, schema: { indexes: () => indexes }, createIndexes });
const memory = (known: [string, string][] = []) => {
  const saved = new Map(known);
  const store: DoneStore = { load: async () => new Map(saved), save: async (m, k) => void saved.set(m, k) };
  return { saved, store };
};

test("só cria os índices novos ou alterados", async () => {
  const a = model("A", [[{ x: 1 }, {}]]);
  const b = model("B", [[{ y: 1 }, { unique: true }]]);
  const { store } = memory([["A", indexKey(a)], ["B", "antigo"]]);
  assert.deepEqual(await ensureIndexes([a, b], store), ["B"]);
  assert.deepEqual(await ensureIndexes([a, b], store), []);
});

test("um índice que falha não fica dado como criado nem trava os outros", async () => {
  const { store, saved } = memory();
  const bad = model("Mau", [], async () => { throw new Error("falhou"); });
  const log = console.error;
  console.error = () => {};
  try {
    assert.deepEqual(await ensureIndexes([bad, model("Bom", [])], store), ["Bom"]);
  } finally {
    console.error = log;
  }
  assert.equal(saved.has("Mau"), false);
});

test("a chave muda com as opções do índice", () => {
  assert.notEqual(indexKey(model("A", [[{ x: 1 }, {}]])), indexKey(model("A", [[{ x: 1 }, { unique: true }]])));
  assert.notEqual(indexKey(model("A", [[{ x: 1 }, { partialFilterExpression: { a: /x/ } }]])), indexKey(model("A", [[{ x: 1 }, { partialFilterExpression: { a: /y/ } }]])));
});
