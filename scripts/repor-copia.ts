/**
 * Repõe uma cópia inteira numa base de dados NOVA e vazia. Para quando se perdeu a base ou a app não abre;
 * para um registo ou uma coleção, usar Definições, Cópias.
 *
 * 1. Descarregar do armazém da Vercel a pasta da cópia (copias/<data>/) para uma pasta do computador.
 * 2. RESTORE_URI="mongodb+srv://.../nome-da-base-nova" \
 *    node --experimental-strip-types --import ./tests/resolve-alias.mjs scripts/repor-copia.ts <pasta>
 * 3. Escrever o código de recuperação quando for pedido.
 *
 * Recusa uma base que já tenha dados. Depois de conferir, a app passa a usar a base nova mudando MONGODB_URI
 * na Vercel. Para ler os acessos é precisa a mesma ENCRYPTION_KEY.
 */
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { BSON, MongoClient } from "mongodb";
import { openBackupKey, openCollection, type BackupManifest } from "@/lib/db-backup/format";
import { MANIFEST } from "@/lib/db-backup/policy";

const folder = process.argv[2];
const uri = process.env.RESTORE_URI;
if (!folder || !uri) throw new Error("Falta a pasta da cópia ou RESTORE_URI.");

const manifest = JSON.parse(await readFile(path.join(folder, MANIFEST), "utf8")) as BackupManifest;
const ask = createInterface({ input: process.stdin, output: process.stdout });
const key = await openBackupKey(manifest, await ask.question("Código de recuperação: "));
ask.close();

const client = await new MongoClient(uri).connect();
try {
  const db = client.db();
  if (db.databaseName === "test") throw new Error("RESTORE_URI tem de indicar o nome da base nova.");
  if ((await db.listCollections().toArray()).length > 0) throw new Error(`A base ${db.databaseName} já tem dados. Nada foi escrito.`);

  for (const c of manifest.collections) {
    const docs = await openCollection(manifest, key, c.name, new Uint8Array(await readFile(path.join(folder, c.name))));
    const col = await db.createCollection(c.name);
    for (let i = 0; i < docs.length; i += 200) {
      // Tipos exatos: Decimal, Long e Int32 voltam como eram.
      await col.insertMany(docs.slice(i, i + 200).map((d) => BSON.deserialize(d, { promoteValues: false, promoteLongs: false })));
    }
    const indexes = c.indexes.filter((x) => x.name !== "_id_").map(({ v, ...rest }) => (void v, rest));
    if (indexes.length) await col.createIndexes(indexes as unknown as Parameters<typeof col.createIndexes>[0]);
    const total = await col.countDocuments();
    if (total !== c.count) throw new Error(`${c.name}: ${total} registos em vez de ${c.count}.`);
    console.log(`${c.name}: ${total}`);
  }
  console.log(`Cópia de ${manifest.createdAt} reposta em ${db.databaseName}.`);
} finally {
  await client.close();
}
