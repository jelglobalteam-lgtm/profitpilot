import { randomUUID } from "node:crypto";
import type { FetchQueryObject, ImapFlow, MessageStructureObject } from "imapflow";
import { simpleParser, type Attachment, type ParsedMail } from "mailparser";

/**
 * Ler um email sem o descarregar inteiro.
 *
 * Um email com seis fotografias de telemóvel passa dos 30 MB. Lido de uma vez, ocupa várias vezes isso em memória, e por
 * isso há um limite. Acima dele, pede-se ao servidor só os cabeçalhos e o texto, e monta-se com eles o mesmo email com
 * uma marca no lugar de cada anexo. Como quem o lê é o mesmo leitor dos outros emails, o texto e os números dos anexos
 * saem iguais. Cada anexo descarrega-se depois, sozinho, só se fizer falta (loadFile).
 */

const PARSE_OPTIONS = {
  skipImageLinks: true,
  skipTextToHtml: true,
  skipTextLinks: true,
  maxHtmlLengthToParse: 3_000_000,
};

/** Um texto maior do que isto vem cortado. */
const MAX_TEXT_PART = 4 * 1024 * 1024;
/** Um email dentro do email vem com os seus anexos. */
const MAX_INNER_MAIL = 20 * 1024 * 1024;
/** Um só anexo, como vem no email (em base64). */
const MAX_FILE_PART = 40 * 1024 * 1024;

export async function parseSource(source: Buffer): Promise<ParsedMail> {
  return simpleParser(source, PARSE_OPTIONS);
}

/**
 * Anexo de um email. Com `part`, o conteúdo ainda está no servidor: `size` é uma estimativa e `encodedSize` o que ocupa
 * no email, sempre maior ou igual ao tamanho real.
 */
export type MailFile = Attachment & { part?: string; encodedSize?: number };
type OpenedMail = { parsed: ParsedMail; files: MailFile[] };
type MailMeta = { uid: number; size?: number; bodyStructure?: MessageStructureObject };
type PartClient = Pick<ImapFlow, "fetchOne" | "downloadMany">;

/** O email pronto a ler: inteiro até `limit` bytes, por partes acima disso. null se já não está na pasta. */
export async function openMessage(c: PartClient, meta: MailMeta, limit: number): Promise<OpenedMail | null> {
  if ((meta.size ?? 0) > limit) return openByParts(c, meta);
  const one = await c.fetchOne(String(meta.uid), { uid: true, source: true }, { uid: true });
  if (!one || !one.source) return null;
  const parsed = await parseSource(one.source);
  return { parsed, files: parsed.attachments ?? [] };
}

/** Os cabeçalhos com um deles trocado, mesmo que ocupe várias linhas. */
function withHeader(head: string, name: string, value: string): string {
  const others = head.replace(new RegExp(`^${name}:.*(?:\\r?\\n[ \\t].*)*(?:\\r?\\n|$)`, "gim"), "").replace(/[\r\n]+$/, "");
  return `${name}: ${value}\r\n${others ? `${others}\r\n` : ""}\r\n`;
}
const isMultipart = (n: MessageStructureObject) => /^multipart\//i.test(n.type || "");

async function openByParts(c: PartClient, meta: MailMeta): Promise<OpenedMail | null> {
  const root = meta.bodyStructure;
  if (!root) return null;
  const leaves = new Map<string, MessageStructureObject>();
  const wanted: NonNullable<FetchQueryObject["bodyParts"]> = [];
  /** O número da parte: um email de uma só parte não o traz, e é a 1. */
  const idOf = (n: MessageStructureObject) => n.part || "1";
  const collect = (n: MessageStructureObject) => {
    if (n !== root) wanted.push(`${idOf(n)}.mime`);
    if (isMultipart(n)) return void n.childNodes?.forEach(collect);
    leaves.set(idOf(n), n);
    const type = (n.type || "").toLowerCase();
    if (type.startsWith("text/")) wanted.push({ key: idOf(n), start: 0, maxLength: MAX_TEXT_PART });
    else if (type.startsWith("message/")) wanted.push({ key: idOf(n), start: 0, maxLength: MAX_INNER_MAIL });
  };
  collect(root);
  const got = await c.fetchOne(String(meta.uid), { uid: true, headers: true, bodyParts: wanted }, { uid: true });
  if (!got || !got.headers) return null;

  const mark = `pp-${randomUUID()}:`;
  const chunks: Buffer[] = [];
  const text = (s: string) => chunks.push(Buffer.from(s, "latin1"));
  const write = (n: MessageStructureObject) => {
    const raw = n === root ? got.headers : got.bodyParts?.get(`${idOf(n)}.mime`);
    if (!raw) throw new Error(`Falta a parte ${idOf(n)} do email.`);
    const head = raw.toString("latin1").replace(/[\r\n]+$/, "");
    if (isMultipart(n)) {
      // Separador nosso: o do email pode vir escrito de várias maneiras.
      const boundary = `pp-${randomUUID()}`;
      text(withHeader(head, "Content-Type", `${n.type}; boundary="${boundary}"`));
      for (const child of n.childNodes ?? []) {
        text(`--${boundary}\r\n`);
        write(child);
        text("\r\n");
      }
      text(`--${boundary}--\r\n`);
      return;
    }
    if (/^(text|message)\//i.test(n.type || "")) {
      text(`${head}\r\n\r\n`);
      chunks.push(got.bodyParts?.get(idOf(n)) || Buffer.alloc(0));
      return;
    }
    // A marca vai em texto simples: a codificação do anexo já não se aplica.
    text(`${withHeader(head, "Content-Transfer-Encoding", "7bit")}${mark}${idOf(n)}`);
  };
  write(root);

  const parsed = await parseSource(Buffer.concat(chunks));
  const files = (parsed.attachments ?? []).map((a): MailFile => {
    const said = a.content.length < 200 ? a.content.toString("latin1").trim() : "";
    if (!said.startsWith(mark)) return a;
    const part = said.slice(mark.length);
    const n = leaves.get(part);
    const encodedSize = n?.size ?? 0;
    // Em base64, cada linha de 76 letras mais a mudança de linha são 57 bytes.
    const size = (n?.encoding || "").toLowerCase() === "base64" ? Math.floor((encodedSize * 57) / 78) : encodedSize;
    return Object.assign(a, { content: Buffer.alloc(0), part, encodedSize, size });
  });
  return { parsed, files };
}

/** O conteúdo de um anexo, descarregado agora se ainda estiver no servidor. null se for grande demais ou não vier. */
export async function loadFile(c: PartClient, uid: number, file: MailFile): Promise<Buffer | null> {
  if (!file.part) return file.content;
  if ((file.encodedSize ?? 0) > MAX_FILE_PART) return null;
  return (await c.downloadMany(String(uid), [file.part], { uid: true }))[file.part]?.content ?? null;
}
