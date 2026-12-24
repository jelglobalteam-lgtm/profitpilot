import { createDecipheriv, createHash, createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { gunzipSync } from "node:zlib";

/**
 * Regras puras para abrir uma imagem do WhatsApp a pedido (sem base de dados nem rede), para se poderem testar.
 * A referência guardada pela ponte é a mensagem original (JSON do Baileys em gzip e base64): diz onde está o
 * ficheiro cifrado e a chave para o abrir. O conteúdo vem de quem enviou a mensagem, por isso nada dele é de confiança.
 */

/** Igual ao limite da ponte (IMG_MAX_BYTES). */
export const MAX_IMAGE_BYTES = 15_000_000;
/** Depois disto a referência é apagada. A ponte só a usa nos primeiros 14 dias e o WhatsApp guarda o ficheiro até 30. */
export const MEDIA_REF_DAYS = 30;
const MAX_REF_JSON = 1_000_000;
const MAC_BYTES = 10;
const HOST = "mmg.whatsapp.net";

type Json = Record<string, unknown>;
export type ImageSource = { url: string; mediaKey: Buffer; sha256: Buffer; info: string; mimetype: string; bytes: number };

/** Erro com um texto que se pode mostrar tal como está. */
export class ImageError extends Error {}

const obj = (v: unknown): Json | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as Json) : null);

/** O Baileys grava os bytes como texto base64 ou como { type: "Buffer", data }. */
function bytes(v: unknown): Buffer {
  const raw = obj(v)?.type === "Buffer" ? obj(v)?.data : v;
  return typeof raw === "string" ? Buffer.from(raw, "base64") : Buffer.alloc(0);
}

function size(v: unknown): number {
  const long = obj(v);
  const n = long && typeof long.low === "number" ? Number(long.high ?? 0) * 2 ** 32 + (long.low >>> 0) : Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** Só endereços do WhatsApp, por https, sem porta nem credenciais. */
export function mediaUrl(directPath: unknown, url: unknown): string {
  const path = typeof directPath === "string" ? directPath : "";
  let host = HOST;
  let full = "";
  try {
    const u = new URL(String(url ?? ""));
    if (u.protocol === "https:" && !u.port && !u.username && !u.password && /^[a-z0-9-]+(\.[a-z0-9-]+)*\.whatsapp\.net$/.test(u.hostname) && u.hostname !== "a.whatsapp.net") {
      host = u.hostname;
      full = u.toString();
    }
  } catch {
    /* sem endereço completo: usa-se o caminho */
  }
  if (!path) return full;
  if (!path.startsWith("/") || path.startsWith("//")) return "";
  try {
    const u = new URL(`https://${host}${path}`);
    return u.hostname === host && !u.port && !u.username ? u.toString() : "";
  } catch {
    return "";
  }
}

const WRAPPERS = ["ephemeralMessage", "documentWithCaptionMessage", "editedMessage"];

/** Onde está a imagem e como se abre. Recusa o que não é imagem e as de visualização única. */
export function imageSource(ref: string): ImageSource {
  let message: Json | null;
  try {
    const json = gunzipSync(Buffer.from(ref, "base64"), { maxOutputLength: MAX_REF_JSON }).toString("utf8");
    message = obj(obj(JSON.parse(json))?.message);
  } catch {
    throw new ImageError("A referência desta imagem não se consegue ler.");
  }
  for (let i = 0; i < 5 && message; i++) {
    if (Object.keys(message).some((k) => k.startsWith("viewOnceMessage"))) throw new ImageError("É uma imagem de visualização única: não se abre.");
    const w: string | undefined = WRAPPERS.find((k) => obj(obj(message?.[k])?.message));
    if (!w) break;
    message = obj(obj(message[w])?.message);
  }
  const image = obj(message?.imageMessage);
  const doc = obj(message?.documentMessage);
  const m = image ?? doc;
  if (!m) throw new ImageError("Esta mensagem não tem uma imagem.");
  if (m.viewOnce === true) throw new ImageError("É uma imagem de visualização única: não se abre.");
  const mimetype = String(m.mimetype ?? "").toLowerCase();
  if (!image && !isImageFile(String(m.fileName ?? ""), mimetype)) throw new ImageError("Esta mensagem traz um documento, não uma imagem: o texto dele está em whatsapp_messages.");
  const url = mediaUrl(m.directPath, m.url);
  const mediaKey = bytes(m.mediaKey);
  const sha256 = bytes(m.fileSha256);
  if (!url || mediaKey.length !== 32 || sha256.length !== 32) throw new ImageError("A referência desta imagem está incompleta.");
  const length = size(m.fileLength);
  if (length > MAX_IMAGE_BYTES) throw new ImageError("Imagem com mais de 15 MB: ver no telemóvel.");
  return { url, mediaKey, sha256, info: image ? "WhatsApp Image Keys" : "WhatsApp Document Keys", mimetype, bytes: length };
}

export const isImageFile = (fileName: string, mimetype: string) => /^image\/(jpeg|png)/i.test(mimetype) || /\.(jpe?g|png)$/i.test(fileName);

/** Abre o ficheiro cifrado e confirma que é, byte a byte, o que foi enviado. */
export function openMedia(encrypted: Buffer, s: Pick<ImageSource, "mediaKey" | "sha256" | "info">): Buffer {
  const damaged = () => new ImageError("O ficheiro que o WhatsApp entregou não corresponde a esta imagem.");
  if (encrypted.length <= MAC_BYTES || (encrypted.length - MAC_BYTES) % 16) throw damaged();
  const keys = Buffer.from(hkdfSync("sha256", s.mediaKey, Buffer.alloc(0), s.info, 112));
  const iv = keys.subarray(0, 16);
  const body = encrypted.subarray(0, -MAC_BYTES);
  const mac = createHmac("sha256", keys.subarray(48, 80)).update(iv).update(body).digest().subarray(0, MAC_BYTES);
  if (!timingSafeEqual(mac, encrypted.subarray(-MAC_BYTES))) throw damaged();
  const d = createDecipheriv("aes-256-cbc", keys.subarray(16, 48), iv);
  let plain: Buffer;
  try {
    plain = Buffer.concat([d.update(body), d.final()]);
  } catch {
    throw damaged();
  }
  if (!createHash("sha256").update(plain).digest().equals(s.sha256)) throw damaged();
  return plain;
}

/** O que dizer quando o WhatsApp não entrega o ficheiro. */
export function refusal(status: number): string {
  if ([403, 404, 410].includes(status)) return `O WhatsApp já não entrega esta imagem (${status}). Costuma acontecer passadas duas a três semanas: ver no telemóvel.`;
  return `O WhatsApp não entregou a imagem (${status}). Tentar mais tarde.`;
}

/** Gasto do Claude ao ver a imagem: blocos de 28 x 28 píxeis. */
export const imageTokens = (width: number, height: number) => Math.ceil(width / 28) * Math.ceil(height / 28);

export type ImageView = { at: Date; requestedBy: string; ok: boolean; tokens: number };

/** Imagens abertas por dia (hora de Lisboa) e por quem as pediu, do dia mais recente para o mais antigo. */
export function viewsByDay(views: ImageView[]) {
  const days = new Map<string, { abertas: number; falhadas: number; tokens: number; quem: Record<string, number> }>();
  for (const v of views) {
    const day = v.at.toLocaleDateString("en-CA", { timeZone: "Europe/Lisbon" });
    const d = days.get(day) ?? { abertas: 0, falhadas: 0, tokens: 0, quem: {} };
    if (v.ok) d.abertas++;
    else d.falhadas++;
    d.tokens += v.tokens;
    if (v.ok) d.quem[v.requestedBy] = (Object.hasOwn(d.quem, v.requestedBy) ? d.quem[v.requestedBy] : 0) + 1;
    days.set(day, d);
  }
  return [...days].sort(([a], [b]) => b.localeCompare(a)).map(([dia, d]) => ({ dia, ...d }));
}
