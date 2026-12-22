/**
 * Formato das cópias da base de dados. Corre no navegador e no servidor: a cópia abre-se no navegador do
 * proprietário e o código de recuperação nunca chega à app.
 *
 * Cada cópia tem uma chave própria (AES-256-GCM), fechada com a chave pública da app (RSA-OAEP). A chave privada
 * vai em cada cópia, fechada com o código de recuperação (160 bits ao acaso, só o proprietário o tem).
 * Cada coleção é um ficheiro: registos BSON seguidos (o formato do mongodump), comprimidos e cifrados.
 */
export type Box = { iv: string; data: string };

export type BackupCollection = {
  name: string;
  count: number;
  /** Tamanho dos registos, antes de comprimir. */
  bytes: number;
  /** Tamanho do ficheiro guardado. */
  size: number;
  iv: string;
  /** Índices, para repor uma base vazia. */
  indexes: Record<string, unknown>[];
};

export type BackupManifest = {
  version: 1;
  id: string;
  createdAt: string;
  wrappedKey: string;
  privateKeyBox: Box;
  collections: BackupCollection[];
};

export type RecoveryKey = { publicKey: string; privateKeyBox: Box };

type Bytes = Uint8Array<ArrayBuffer>;

const RSA = { name: "RSA-OAEP", hash: "SHA-256" } as const;
/** Sem I, L, O e U, para não se confundirem ao copiar à mão. */
const ALPHABET = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";
const CODE_LENGTH = 32;
const utf8 = (s: string) => new TextEncoder().encode(s) as Bytes;

export function toBase64(bytes: Uint8Array): string {
  let s = "";
  for (let i = 0; i < bytes.length; i += 8192) s += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(s);
}

export function fromBase64(text: string): Bytes {
  return Uint8Array.from(atob(text), (c) => c.charCodeAt(0));
}

/** Liga cada ficheiro à sua cópia e à sua coleção: trocado de sítio, não abre. */
export const fileContext = (backupId: string, collection: string) => `${backupId}/${collection}`;

/** Oito grupos de quatro letras e números: 160 bits ao acaso. */
export function newRecoveryCode(): string {
  const chars = [...crypto.getRandomValues(new Uint8Array(CODE_LENGTH))].map((b) => ALPHABET[b % 32]).join("");
  return chars.match(/.{4}/g)!.join("-");
}

/** Aceita minúsculas, espaços e as letras que se confundem. Devolve null se não for um código completo. */
export function normalizeRecoveryCode(text: string): string | null {
  const s = text.toUpperCase().replace(/[\s-]/g, "").replace(/O/g, "0").replace(/[IL]/g, "1");
  return s.length === CODE_LENGTH && [...s].every((c) => ALPHABET.includes(c)) ? s : null;
}

async function codeKey(code: string): Promise<CryptoKey> {
  const clean = normalizeRecoveryCode(code);
  if (!clean) throw new Error("O código de recuperação tem 32 letras e números. Confirme se o copiou inteiro.");
  const base = await crypto.subtle.importKey("raw", utf8(clean), "HKDF", false, ["deriveKey"]);
  return crypto.subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt: new Uint8Array(32), info: utf8("profitpilot-copias-v1") },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
}

/** Cria o par de chaves. Só a pública e a privada já fechada com o código saem do navegador. */
export async function createRecoveryKey(code: string): Promise<RecoveryKey> {
  const pair = await crypto.subtle.generateKey(
    { ...RSA, modulusLength: 4096, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ["encrypt", "decrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const secret = await crypto.subtle.exportKey("pkcs8", pair.privateKey);
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, await codeKey(code), secret);
  return {
    publicKey: toBase64(new Uint8Array(await crypto.subtle.exportKey("spki", pair.publicKey))),
    privateKeyBox: { iv: toBase64(iv), data: toBase64(new Uint8Array(data)) },
  };
}

/** Abre a chave de uma cópia com o código de recuperação. */
export async function openBackupKey(manifest: BackupManifest, code: string): Promise<CryptoKey> {
  const key = await codeKey(code);
  try {
    const box = manifest.privateKeyBox;
    const secret = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(box.iv) }, key, fromBase64(box.data));
    const priv = await crypto.subtle.importKey("pkcs8", secret, RSA, false, ["decrypt"]);
    const raw = await crypto.subtle.decrypt(RSA, priv, fromBase64(manifest.wrappedKey));
    return await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  } catch {
    throw new Error("Este código não abre esta cópia. Se o código foi trocado, use o que estava em vigor nesse dia.");
  }
}

/** Separa registos BSON seguidos: os primeiros quatro bytes de cada um dizem o seu tamanho. */
export function splitBson(bytes: Bytes): Bytes[] {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const docs: Bytes[] = [];
  for (let at = 0; at < bytes.length; ) {
    const length = at + 4 <= bytes.length ? view.getInt32(at, true) : 0;
    if (length < 5 || at + length > bytes.length) throw new Error("A cópia está incompleta.");
    docs.push(bytes.subarray(at, at + length));
    at += length;
  }
  return docs;
}

/** Decifra, descomprime e separa os registos de uma coleção. Recusa um ficheiro alterado ou incompleto. */
export async function openCollection(
  manifest: BackupManifest,
  key: CryptoKey,
  name: string,
  file: ArrayBuffer | Bytes,
): Promise<Bytes[]> {
  const meta = manifest.collections.find((c) => c.name === name);
  if (!meta) throw new Error("Esta coleção não existe na cópia.");
  let packed: ArrayBuffer;
  try {
    packed = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: fromBase64(meta.iv), additionalData: utf8(fileContext(manifest.id, name)) },
      key,
      file,
    );
  } catch {
    throw new Error("O ficheiro da cópia está estragado ou foi alterado.");
  }
  const plain = new Blob([packed]).stream().pipeThrough(new DecompressionStream("gzip"));
  const docs = splitBson(new Uint8Array(await new Response(plain).arrayBuffer()));
  if (docs.length !== meta.count) throw new Error("A cópia está incompleta.");
  return docs;
}
