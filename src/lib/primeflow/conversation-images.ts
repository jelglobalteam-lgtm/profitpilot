import type { McpContent } from "@/lib/mail/imap-tools";

/**
 * Imagens das conversas de cotação da PrimeFlow (tabelas de medidas, fotografias da fábrica).
 * A API só as traz com is_image_required=1 e as ligações expiram: descarregam-se logo e devolve-se a imagem.
 */

type Json = Record<string, unknown>;
/** key: a mesma imagem em leituras diferentes (a ligação muda de cada vez e n depende do filtro). */
export type ConversationImage = { n: number; key: string; supplier: string; by: string; at: string; note: string; url: string };
type Fetched = { data: string; mimeType: string };
export type ImageLoader = (url: string) => Promise<Fetched>;

export const MAX_IMAGES = 8;
/** Limite de cada ficheiro descarregado. */
export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;
/** Limite de cada imagem já reduzida e do conjunto (base64): a resposta da Vercel não passa de 4,5 MB. */
export const MAX_IMAGE_CHARS = 1_500_000;
export const MAX_TOTAL_CHARS = 3_500_000;

const str = (v: unknown) => (v === null || v === undefined ? "" : String(v).trim());
const list = (v: unknown): Json[] => (Array.isArray(v) ? (v as Json[]) : []);

/** Só https e só nomes de domínio (nunca um IP nem a própria máquina). */
export function safeImageUrl(v: unknown): string {
  try {
    const u = new URL(str(v));
    const host = u.hostname.toLowerCase();
    if (u.protocol !== "https:" || u.username || u.port) return "";
    if (host.startsWith("[") || /^[\d.]+$/.test(host) || !host.includes(".") || /\.(local|internal|localhost)$/.test(host)) return "";
    return u.toString();
  } catch {
    return "";
  }
}

/** Todas as imagens, numeradas pela ordem da conversa; 'supplier' filtra pelo nome do fornecedor. */
export function conversationImages(d: Json, supplier = ""): ConversationImage[] {
  const out: ConversationImage[] = [];
  const wanted = supplier.toLowerCase();
  const seen = new Map<string, number>();
  for (const s of list(d.suppliers)) {
    const name = str(s.supplier_name);
    for (const m of list(s.conversation)) {
      for (const a of list(m.attachment)) {
        const url = safeImageUrl(a?.attachment_link);
        if (!url) continue;
        const from = [name, str(m.created_at), str(m.created_by)].join("|");
        const at = (seen.get(from) ?? 0) + 1;
        seen.set(from, at);
        if (wanted && !name.toLowerCase().includes(wanted)) continue;
        const note = str(m.description).replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim().slice(0, 160);
        out.push({ n: out.length + 1, key: `${from}|${at}`, supplier: name, by: str(m.created_by), at: str(m.created_at), note, url });
      }
    }
  }
  return out;
}

/** Descarrega a partir da imagem 'from' até ao limite de número ou de tamanho e diz por onde continuar. Junta a 'shown' as que mostrou. */
export async function imagesContent(images: ConversationImage[], from: number, load: ImageLoader, shown: string[] = []): Promise<McpContent[]> {
  if (!images.length) return [{ type: "text", text: "Imagens: nenhuma nesta conversa." }];
  const start = Math.max(1, Math.floor(from) || 1);
  const batch = images.slice(start - 1, start - 1 + MAX_IMAGES);
  if (!batch.length) return [{ type: "text", text: `Imagens: ${images.length} no total; não há nenhuma a partir da ${start}.` }];
  const loaded = await Promise.all(
    batch.map((i) => load(i.url).catch((e: unknown) => (e instanceof Error ? e.message : "erro"))),
  );
  const content: McpContent[] = [];
  let total = 0;
  let next = start + batch.length;
  for (const [k, img] of batch.entries()) {
    const file = loaded[k];
    const label = `Imagem ${img.n} de ${images.length} · ${img.supplier} · ${img.at} ${img.by}${img.note ? `: ${img.note}` : ""}`;
    if (typeof file === "string") {
      content.push({ type: "text", text: `${label}\nNão foi possível ler esta imagem (${file}).` });
      continue;
    }
    if (file.data.length > MAX_IMAGE_CHARS) {
      content.push({ type: "text", text: `${label}\nImagem demasiado grande, mesmo reduzida: pedir com max_px menor.` });
      continue;
    }
    if (total + file.data.length > MAX_TOTAL_CHARS) {
      next = img.n;
      break;
    }
    total += file.data.length;
    shown.push(img.key);
    content.push({ type: "text", text: label }, { type: "image", data: file.data, mimeType: file.mimeType });
  }
  if (next <= images.length) content.push({ type: "text", text: `Há mais imagens: pedir com image_from=${next}.` });
  return content;
}

/** Lê o corpo sem passar do limite, mesmo que o servidor não diga o tamanho. */
export async function readLimited(res: Response, max = MAX_IMAGE_BYTES): Promise<Buffer> {
  const tooBig = () => new Error(`mais de ${Math.round(max / 1024 / 1024)} MB`);
  if (Number(res.headers.get("content-length")) > max) {
    await res.body?.cancel();
    throw tooBig();
  }
  const reader = res.body?.getReader();
  if (!reader) throw new Error("resposta vazia");
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.length;
    if (size > max) {
      await reader.cancel();
      throw tooBig();
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
