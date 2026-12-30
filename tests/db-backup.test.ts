import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { Readable } from "node:stream";
import { BSON } from "bson";
import {
  createRecoveryKey,
  newRecoveryCode,
  normalizeRecoveryCode,
  openBackupKey,
  openCollection,
  type BackupManifest,
} from "@/lib/db-backup/format";
import { inBatches, searchRecords, toRecord } from "@/lib/db-backup/browse";
import {
  KEEP_BACKUPS,
  backupIdFor,
  collectionLabel,
  filesToPrune,
  isBackedUp,
  isBackupId,
  isCollectionName,
  isRestorable,
  isStale,
  type StoredFile,
} from "@/lib/db-backup/policy";
import type { BackupStorage } from "@/lib/db-backup/storage";
import { hasProof, recordProof, writeBackup } from "@/lib/db-backup/write";
import { pendingDecisions, pendingHref } from "@/lib/cs-pending-items";

const secret = randomBytes(32).toString("base64");
const now = new Date("2026-12-27T04:00:00Z");

function memoryStorage(damage?: (path: string, body: Buffer) => Buffer) {
  const files = new Map<string, Buffer>();
  const storage: BackupStorage = {
    async write(path, body) {
      const data = body instanceof Readable ? Buffer.concat((await body.toArray()) as Buffer[]) : body;
      files.set(path, damage ? damage(path, data) : data);
    },
    async read(path) {
      const f = files.get(path);
      return f ? (new Response(new Uint8Array(f)).body as ReadableStream<Uint8Array>) : null;
    },
    async list(prefix) {
      return [...files].filter(([p]) => p.startsWith(prefix)).map(([path, b]) => ({ path, size: b.length, uploadedAt: now }));
    },
    async remove(paths) {
      paths.forEach((p) => files.delete(p));
    },
  };
  return { files, storage };
}

type Docs = Record<string, unknown>[];
/** Só o que a cópia usa do MongoDB. `sizes` finge uma coleção grande, para ela seguir aos bocados. */
function fakeDb(data: Record<string, Docs>, sizes: Record<string, number> = {}) {
  return {
    listCollections: () => ({ toArray: async () => Object.keys(data).map((name) => ({ name })) }),
    collection: (name: string) => ({
      aggregate: () => ({ toArray: async () => [{ storageStats: { size: sizes[name] ?? 1 } }] }),
      find: () => ({ sort: () => Readable.from(data[name].map((d) => Buffer.from(BSON.serialize(d)))) }),
      indexes: async () => [{ v: 2, key: { _id: 1 }, name: "_id_" }],
    }),
  } as unknown as Parameters<typeof writeBackup>[0]["db"];
}

const id = (n: number) => new BSON.ObjectId(n.toString(16).padStart(24, "0"));
const data = {
  workspaceaccesscredentials: [
    { _id: id(1), title: "Acesso inventado", passwordEncrypted: "aa.bb.cc", deletedAt: null },
    { _id: id(2), title: "Outro", passwordEncrypted: "dd.ee.ff", deletedAt: null },
  ],
  temas_grandes: Array.from({ length: 50 }, (_, i) => ({ _id: id(100 + i), corpo: "x".repeat(2000), valor: BSON.Decimal128.fromString("1.10") })),
  vazia: [],
  sessions: [{ _id: id(3), tokenHash: "não pode ir" }],
};

const code = newRecoveryCode();
const recovery = await createRecoveryKey(code);

describe("cópia e abertura", async () => {
  const { files, storage } = memoryStorage();
  const manifest = await writeBackup({ db: fakeDb(data, { temas_grandes: 50_000_000 }), storage, recovery, secret, now });
  const file = (name: string) => new Uint8Array(files.get(`copias/${manifest.id}/${name}`)!);

  it("abre com o código e devolve os registos iguais, pequenos ou grandes", async () => {
    const key = await openBackupKey(manifest, code.toLowerCase().replaceAll("-", " "));
    for (const name of ["workspaceaccesscredentials", "temas_grandes", "vazia"] as const) {
      const docs = await openCollection(manifest, key, name, file(name));
      assert.deepEqual(docs.map((d) => Buffer.from(d)), data[name].map((d) => Buffer.from(BSON.serialize(d))), name);
    }
  });
  it("as sessões abertas não vão na cópia e o ficheiro não tem texto legível", () => {
    assert.ok(!manifest.collections.some((c) => c.name === "sessions"));
    for (const [path, body] of files) assert.ok(!body.includes("Acesso inventado") && !body.includes(code), path);
  });
  it("recusa outro código, um ficheiro estragado e um ficheiro trocado", async () => {
    await assert.rejects(openBackupKey(manifest, newRecoveryCode()), /não abre esta cópia/);
    await assert.rejects(openBackupKey(manifest, "ABC"), /32 letras/);
    const key = await openBackupKey(manifest, code);
    const bad = file("workspaceaccesscredentials");
    bad[20] ^= 1;
    await assert.rejects(openCollection(manifest, key, "workspaceaccesscredentials", bad), /estragado/);
    await assert.rejects(openCollection(manifest, key, "vazia", file("workspaceaccesscredentials")), /estragado/);
    const other: BackupManifest = { ...manifest, id: "2026-12-20T04-00-00Z" };
    await assert.rejects(openCollection(other, key, "vazia", file("vazia")), /estragado/);
  });
  it("só aceita registos que saíram desta cópia", () => {
    const proofs = Buffer.from(JSON.parse(files.get(`copias/${manifest.id}/registos.json`)!.toString()).workspaceaccesscredentials, "base64");
    const doc = data.workspaceaccesscredentials[0];
    const proof = (d: object, col = "workspaceaccesscredentials", copy = manifest.id) => recordProof(secret, copy, col, BSON.serialize(d));
    assert.equal(hasProof(proofs, proof(doc)), true);
    assert.equal(hasProof(proofs, proof({ ...doc, title: "inventado" })), false);
    assert.equal(hasProof(proofs, proof(doc, "users")), false);
    assert.equal(hasProof(proofs, proof(doc, undefined, "2026-12-20T04-00-00Z")), false);
  });
});

describe("cópia que corre mal", () => {
  it("um ficheiro mal guardado faz falhar a cópia, sem manifesto e sem apagar as antigas", async () => {
    for (const [name, sizes] of [["workspaceaccesscredentials", {}], ["temas_grandes", { temas_grandes: 50_000_000 }]] as const) {
      const { files, storage } = memoryStorage((p, b) => (p.endsWith(`/${name}`) ? b.subarray(1) : b));
      for (let i = 0; i < KEEP_BACKUPS + 1; i++) files.set(`copias/2026-01-0${i + 1}T04-00-00Z/manifesto.json`, Buffer.from("{}"));
      await assert.rejects(writeBackup({ db: fakeDb(data, sizes), storage, recovery, secret, now }), /não ficou/);
      assert.equal([...files.keys()].filter((p) => p.endsWith("manifesto.json")).length, KEEP_BACKUPS + 1);
    }
  });
});

describe("regras", () => {
  const f = (copy: string, file: string, at = now): StoredFile => ({ path: `copias/${copy}/${file}`, size: 1, uploadedAt: at });
  it("guarda as últimas oito e limpa restos de cópias falhadas com mais de um dia", () => {
    const good = Array.from({ length: 10 }, (_, i) => backupIdFor(new Date(Date.UTC(2026, 9, 1 + i * 7, 4))));
    const files = good.flatMap((g) => [f(g, "orders"), f(g, "manifesto.json")]);
    const old = new Date(now.getTime() - 2 * 86_400_000);
    files.push(f("2026-12-25T04-00-00Z", "orders", old), f("2026-12-27T03-59-00Z", "orders"));
    const gone = filesToPrune(files, now);
    assert.deepEqual([...new Set(gone.map((p) => p.split("/")[1]))].sort(), [good[0], good[1], "2026-12-25T04-00-00Z"].sort());
  });
  it("avisa ao fim de oito dias sem cópia boa, e nunca com as cópias desligadas", () => {
    const ago = (days: number) => new Date(now.getTime() - days * 86_400_000);
    assert.equal(isStale({ enabledAt: null, lastSuccessAt: null }, now), false);
    assert.equal(isStale({ enabledAt: ago(2), lastSuccessAt: null }, now), false);
    assert.equal(isStale({ enabledAt: ago(9), lastSuccessAt: null }, now), true);
    assert.equal(isStale({ enabledAt: ago(60), lastSuccessAt: ago(7) }, now), false);
    assert.equal(isStale({ enabledAt: ago(60), lastSuccessAt: ago(9) }, now), true);
  });
  it("o que envia, paga ou dá acesso só se consulta; uma coleção nova também", () => {
    for (const c of ["cs_cases", "whatsapp_outbox", "whatsapp_bridge", "cs_mia_messages", "users", "memberships", "sessions", "automation_pause", "coleção_nova", "constructor"]) {
      assert.equal(isRestorable(c), false, c);
    }
    assert.equal(isRestorable("workspaceaccesscredentials"), true);
    assert.equal(collectionLabel("workspaceaccesscredentials"), "Acessos");
    assert.equal(isBackedUp("sessions"), false);
    assert.equal(isBackedUp("app_indexes"), false);
  });
  it("nomes de cópias e coleções não saem da pasta", () => {
    assert.equal(isBackupId(backupIdFor(now)), true);
    for (const bad of ["..", "../x", "2026", "a/b"]) assert.equal(isBackupId(bad), false, bad);
    for (const bad of ["..", "a/b", "", "a..b"]) assert.equal(isCollectionName(bad), false, bad);
  });
  it("o código aceita letras parecidas e minúsculas", () => {
    assert.match(code, /^([0-9A-HJKMNP-TV-Z]{4}-){7}[0-9A-HJKMNP-TV-Z]{4}$/);
    assert.equal(normalizeRecoveryCode("oil0".repeat(8)), "0110".repeat(8));
    assert.equal(normalizeRecoveryCode("u".repeat(32)), null);
  });
});

describe("procurar e avisar", () => {
  const rec = (d: object) => toRecord(new Uint8Array(BSON.serialize(d)));
  it("procura sem acentos e não mostra nem procura campos secretos", () => {
    const r = [rec({ _id: id(1), title: "Expedição Itália", passwordEncrypted: "segredo" }), rec({ _id: id(2), title: "Outro", deletedAt: now })];
    assert.deepEqual(searchRecords(r, "italia expedicao").map((x) => x.label), ["Expedição Itália"]);
    assert.equal(searchRecords(r, "segredo").length, 0);
    assert.match(r[1].detail, /já estava apagado/);
  });
  it("divide os pedidos pelo limite de tamanho", () => {
    assert.deepEqual(inBatches([2, 2, 2, 9, 1], (x) => x, 5), [[2, 2], [2], [9], [1]]);
    assert.deepEqual(inBatches([], () => 1), []);
  });
  it("a cópia em atraso aparece no quadro e leva às Definições", () => {
    const base = { cases: [], miaDrafts: [], outbox: [], counterOffers: [], invoiceMessages: [] };
    assert.equal(pendingDecisions({ ...base, staleBackup: null }).items.length, 0);
    const [item] = pendingDecisions({ ...base, staleBackup: { at: now.toISOString() } }).items;
    assert.equal(item.label, "cópia de segurança em atraso");
    assert.equal(pendingHref(item.tab), "/definicoes#copias");
  });
});
