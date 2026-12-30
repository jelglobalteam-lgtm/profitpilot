import { createHash } from "node:crypto";
import mongoose from "mongoose";

/**
 * Por defeito, o mongoose cria todas as coleções e índices sempre que um servidor arranca: 290 pedidos à base de dados
 * antes da primeira página, em cada arranque na Vercel. Medido a 30/12/2026: 12 s a mais com a base de dados lenta, e
 * acima do limite de 100 pedidos por segundo do plano gratuito.
 * Aqui guarda-se o que já foi criado, por modelo, e só se cria o que é novo ou mudou.
 */
const DONE = "app_indexes";

type IndexedModel = { modelName: string; collection: { name: string }; schema: { indexes(): unknown }; createIndexes(): Promise<unknown> };

/** Muda quando mudam os índices do modelo. */
export function indexKey(m: Pick<IndexedModel, "collection" | "schema">): string {
  const text = JSON.stringify([m.collection.name, m.schema.indexes()], (_, v) => (v instanceof RegExp ? String(v) : v));
  return createHash("sha1").update(text).digest("hex");
}

export type DoneStore = { load(): Promise<Map<string, string>>; save(model: string, key: string): Promise<void> };

/** Cria os índices em falta, um modelo de cada vez, para não ocupar as ligações de quem abre uma página. */
export async function ensureIndexes(models: IndexedModel[], done: DoneStore): Promise<string[]> {
  const known = await done.load();
  const created: string[] = [];
  for (const m of models) {
    const key = indexKey(m);
    if (known.get(m.modelName) === key) continue;
    try {
      await m.createIndexes();
      // Só depois de criados: se o servidor parar a meio, o seguinte continua.
      await done.save(m.modelName, key);
      created.push(m.modelName);
    } catch (e) {
      console.error(`[índices] ${m.modelName}:`, e);
    }
  }
  return created;
}

const store: DoneStore = {
  async load() {
    const rows = await mongoose.connection.collection<{ _id: string; key: string }>(DONE).find({}).toArray();
    return new Map(rows.map((r) => [r._id, r.key]));
  },
  async save(model, key) {
    await mongoose.connection.collection<{ _id: string; key: string }>(DONE).updateOne({ _id: model }, { $set: { key, at: new Date() } }, { upsert: true });
  },
};

const seen = new Set<string>();
let running = false;

/** Chama-se em cada ligação: confere em segundo plano os modelos que este servidor ainda não conferiu (cada página traz os seus). */
export function ensureIndexesInBackground(): void {
  if (running) return;
  const names = mongoose.modelNames().filter((n) => !seen.has(n));
  if (!names.length) return;
  running = true;
  for (const n of names) seen.add(n);
  ensureIndexes(names.map((n) => mongoose.model(n) as unknown as IndexedModel), store)
    .catch((e) => {
      // Sem a lista do que já existe não se cria nada; tenta-se na ligação seguinte.
      for (const n of names) seen.delete(n);
      console.error("[índices] leitura do que já existe:", e);
    })
    .finally(() => {
      running = false;
    });
}
