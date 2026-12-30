import {
  AuthenticationFailure,
  ImapFlow,
  type FetchMessageObject,
  type ListResponse,
  type MessageAddressObject,
  type MessageStructureObject,
  type SearchObject,
} from "imapflow";
import { convert as htmlToText } from "html-to-text";
import type { AddressObject, ParsedMail } from "mailparser";
import { loadFile, openMessage, parseSource } from "@/lib/mail/message-parts";
import { isPdf, readPdf } from "@/lib/mail/pdf";
import { MIN_PHOTO_BYTES, isHeic, isPhotoAttachment, photoToJpeg } from "@/lib/mail/photos";

/**
 * Ferramentas mail_* do conector MCP: falam com a caixa de email da loja por IMAP.
 * Recebem as credenciais já resolvidas (ver src/lib/mailbox.ts, que as lê do cofre)
 * e nunca as devolvem nas respostas.
 */

type Json = Record<string, unknown>;
export type McpContent =
  | { type: "text"; text: string }
  | { type: "image"; data: string; mimeType: string };
export type McpResult = { content: McpContent[]; isError: boolean };

export const ok = (t: string): McpResult => ({ content: [{ type: "text", text: t }], isError: false });
export const fail = (t: string): McpResult => ({ content: [{ type: "text", text: t }], isError: true });

export class MailError extends Error {}

export const DEFAULT_HOST = "imap.hostinger.com";
export const DEFAULT_PORT = 993;
/** As rotinas nunca mexem na Alma Vicentina (decisão do Emanuel). */
export const BLOCKED_MAILBOX = /alma[\s._-]*vicentina/i;
/** Tempo máximo de trabalho por chamada (a rota tem 60 s). */
const TIME_BUDGET_MS = 40_000;
/** Acima disto o email lê-se por partes, sem o descarregar inteiro (ver message-parts.ts). */
const MAX_SOURCE_BYTES = 20 * 1024 * 1024;

const LISBON = new Intl.DateTimeFormat("pt-PT", {
  timeZone: "Europe/Lisbon",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
  hour12: false,
});

function fmtDate(d: Date | string | undefined | null): string {
  if (!d) return "?";
  const x = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(x.getTime())) return "?";
  return LISBON.format(x).replace(",", "");
}

function stripAccents(s: string) {
  return s.normalize("NFD").replace(/[̀-ͯ]/g, "");
}
function key(s: string) {
  return stripAccents(s).toLowerCase().replace(/\s+/g, " ").trim();
}
function kb(n: number | undefined) {
  if (!n) return "0 KB";
  return n >= 1024 * 1024
    ? `${(n / 1024 / 1024).toFixed(1).replace(".", ",")} MB`
    : `${Math.max(1, Math.round(n / 1024))} KB`;
}
function clip(s: string, max: number, hint = "") {
  if (s.length <= max) return s;
  return `${s.slice(0, max)}\n[... cortado: mais ${s.length - max} caracteres${hint}]`;
}
function cleanText(s: string | undefined | null) {
  return (s ?? "")
    .replace(/\r/g, "")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}
export function webmailPath(folderPath: string, uid: number) {
  return `mailboxes/${encodeURIComponent(folderPath)}/${uid}`;
}
function parseUids(v: unknown): number[] {
  const arr = Array.isArray(v) ? v : String(v ?? "").split(/[\s,;]+/);
  return [
    ...new Set(
      arr.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0),
    ),
  ];
}
function num(v: unknown, def: number, min: number, max: number) {
  const n = Number(v);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export type MailboxCred = {
  address: string;
  password: string;
  host: string;
  port: number;
  storeName: string | null;
  /** Workspace dono da credencial, para registar a leitura (só no conector). */
  workspaceId?: string | null;
};

export function parseHost(url: string): { host: string; port: number } {
  const m = url
    .trim()
    .match(/^(?:imaps?:\/\/)?(imap[a-z0-9.-]*\.[a-z]{2,})(?::(\d{2,5}))?\/?$/i);
  if (m) return { host: m[1].toLowerCase(), port: m[2] ? Number(m[2]) : DEFAULT_PORT };
  return { host: DEFAULT_HOST, port: DEFAULT_PORT };
}

export async function withClient<T>(cred: MailboxCred, fn: (c: ImapFlow) => Promise<T>): Promise<T> {
  const client = new ImapFlow({
    host: cred.host,
    port: cred.port,
    secure: cred.port !== 143,
    auth: { user: cred.address, pass: cred.password },
    logger: false,
    disableAutoIdle: true,
    connectionTimeout: 15_000,
    greetingTimeout: 10_000,
    socketTimeout: 55_000,
  });
  client.on("error", () => {
    /* tratado no connect/comandos */
  });
  try {
    await client.connect();
  } catch (e) {
    const authFailed =
      e instanceof AuthenticationFailure ||
      Boolean((e as { authenticationFailed?: boolean })?.authenticationFailed);
    throw new MailError(
      authFailed
        ? `O servidor recusou a palavra-passe guardada para ${cred.address}: o Emanuel tem de a atualizar no cofre de acessos. Até lá, usar o webmail.`
        : `Não foi possível ligar a ${cred.host}:${cred.port} (${e instanceof Error ? e.message : "erro"}). Tentar de novo; se repetir, usar o webmail.`,
    );
  }
  try {
    return await fn(client);
  } finally {
    try {
      await client.logout();
    } catch {
      client.close();
    }
  }
}

// ---------------------------------------------------------------------------
// Pastas

const SPECIAL: Array<[RegExp, string]> = [
  [/^(inbox|entrada|caixa de entrada|posta in arrivo|posteingang|inbox principal)$/i, "INBOX"],
  [/^(lixo|trash|reciclagem|cestino|papierkorb|prullenbak|deleted|deleted items|itens eliminados)$/i, "\\Trash"],
  [/^(enviados|enviadas|sent|sent items|inviata|posta inviata|gesendet|verzonden|itens enviados)$/i, "\\Sent"],
  [/^(spam|junk|lixo eletronico|indesiderata)$/i, "\\Junk"],
  [/^(rascunhos|drafts|bozze|entwurfe|concepten)$/i, "\\Drafts"],
  [/^(arquivo|archive|archivio|archiv|archief)$/i, "\\Archive"],
];

export function isSelectable(f: ListResponse) {
  return ![...(f.flags ?? [])].some((x) => /\\noselect|\\nonexistent/i.test(x));
}

export function resolveFolder(list: ListResponse[], arg: unknown): ListResponse | null {
  const raw = String(arg ?? "").trim() || "INBOX";
  const exact = list.find((x) => x.path.toLowerCase() === raw.toLowerCase());
  if (exact) return exact;
  const plain = stripAccents(raw).toLowerCase().trim();
  for (const [re, use] of SPECIAL) {
    if (!re.test(plain)) continue;
    if (use === "INBOX") return list.find((x) => x.path.toUpperCase() === "INBOX") ?? null;
    const f = list.find((x) => x.specialUse === use);
    if (f) return f;
  }
  const target = key(raw);
  const byName = list.filter((x) => key(x.name) === target);
  if (byName.length === 1) return byName[0];
  const byTail = list.filter(
    (x) => key(x.path.split(x.delimiter || ".").slice(1).join(x.delimiter || ".")) === target,
  );
  if (byTail.length === 1) return byTail[0];
  return byName[0] ?? null;
}

function folderLabel(f: ListResponse) {
  return f.path === f.name ? f.path : `${f.path} («${f.name}»)`;
}

async function getFolder(c: ImapFlow, arg: unknown) {
  const list = await c.list();
  const f = resolveFolder(list, arg);
  if (!f) {
    throw new MailError(
      `Pasta «${String(arg ?? "")}» não existe. Pastas: ${list
        .filter(isSelectable)
        .map((x) => x.path)
        .join(" | ")}`,
    );
  }
  return { folder: f, list };
}

// ---------------------------------------------------------------------------
// Formatação

function addrOf(a?: MessageAddressObject[]) {
  if (!a?.length) return "";
  return a
    .map((x) => (x.name && x.address ? `${x.name} <${x.address}>` : x.address || x.name || ""))
    .filter(Boolean)
    .join(", ");
}
function parsedAddr(a?: AddressObject | AddressObject[]) {
  if (!a) return "";
  const list = Array.isArray(a) ? a : [a];
  return list.map((x) => x.text).filter(Boolean).join(", ");
}

export function structureSummary(node?: MessageStructureObject) {
  let files = 0;
  let images = 0;
  let forwarded = 0;
  const walk = (x: MessageStructureObject) => {
    const type = (x.type || "").toLowerCase();
    if (type === "message/rfc822") {
      forwarded++;
      return;
    }
    if (x.childNodes?.length) {
      x.childNodes.forEach(walk);
      return;
    }
    const disp = (x.disposition || "").toLowerCase();
    const fname = x.dispositionParameters?.filename || x.parameters?.name;
    const isFile = disp === "attachment" || (Boolean(fname) && !type.startsWith("text/"));
    if (!isFile) return;
    files++;
    if (isPhotoAttachment({ contentType: type, filename: fname, size: x.size })) images++;
  };
  if (node) walk(node);
  return { files, images, forwarded };
}

function listLine(m: FetchMessageObject) {
  const flags = m.flags ?? new Set<string>();
  const tags: string[] = [];
  if (!flags.has("\\Seen")) tags.push("por ler");
  if (flags.has("\\Answered")) tags.push("respondido");
  if (flags.has("\\Flagged")) tags.push("marcado");
  const s = structureSummary(m.bodyStructure);
  if (s.images) tags.push(`${s.images} fotografia${s.images > 1 ? "s" : ""}`);
  if (s.files > s.images) tags.push(`${s.files - s.images} anexo${s.files - s.images > 1 ? "s" : ""}`);
  if (s.forwarded) tags.push("reencaminhado em anexo");
  const subject = clip((m.envelope?.subject ?? "(sem assunto)").replace(/\s+/g, " "), 140);
  return `[uid ${m.uid}] ${fmtDate(m.internalDate ?? m.envelope?.date)} · ${addrOf(m.envelope?.from) || "?"} · ${subject}${
    tags.length ? ` · ${tags.join(", ")}` : ""
  }`;
}

// Marcas de citação (resposta) e de reencaminhamento no texto simples.
const REPLY_MARKERS: RegExp[] = [
  /^[ \t]*(?:On|Il giorno|Il|Am|Op|Le|El|Em|No dia|Den)\s(?:(?!\n[ \t]*\n)[\s\S]){3,320}?\s(?:wrote|ha scritto|schrieb|schreef|a écrit|escribió|escreveu|skrev)\b[^\n]{0,80}:[ \t]*$/im,
  /^[ \t]*-{2,}[ \t]*(?:Original Message|Messaggio originale|Ursprüngliche Nachricht|Originalnachricht|Oorspronkelijk bericht|Mensagem original|Message d'origine|Mensaje original)[ \t]*-{2,}/im,
  /^[ \t]*_{10,}[ \t]*\n[ \t]*(?:From|Da|Von|Van|De|Od):/im,
  /^[ \t]*(?:From|Da|Von|Van|De):[ \t][^\n]+\n[ \t]*(?:Sent|Inviato|Gesendet|Verzonden|Enviado|Envoyé|Data|Datum|Date):[ \t]/im,
  /^>[^\n]*/m,
];
const FORWARD_MARKER =
  /^[ \t]*(?:-{2,}[ \t]*)?(?:Forwarded message|Messaggio inoltrato|Inizio messaggio inoltrato|Begin forwarded message|Weitergeleitete Nachricht|Anfang der weitergeleiteten Nachricht|Doorgestuurd bericht|Begin doorgestuurd bericht|Mensagem encaminhada|Mensagem reencaminhada|Message transféré|Mensaje reenviado)/im;

export function splitQuoted(text: string): { latest: string; quoted: string } {
  let idx = -1;
  let isAngle = false;
  for (const re of REPLY_MARKERS) {
    const m = re.exec(text);
    if (m && (idx === -1 || m.index < idx)) {
      idx = m.index;
      isAngle = m[0].startsWith(">");
    }
  }
  if (idx <= 0) return { latest: text, quoted: "" };
  const fwd = FORWARD_MARKER.exec(text);
  if (fwd && fwd.index < idx) return { latest: text, quoted: "" };
  if (isAngle) {
    // Resposta intercalada (o cliente responde entre as linhas citadas): não separar.
    let sawQuote = false;
    let ownAfterQuote = false;
    for (const l of text.slice(idx).split("\n")) {
      if (l.startsWith(">")) {
        if (ownAfterQuote) return { latest: text, quoted: "" };
        sawQuote = true;
      } else if (sawQuote && l.trim()) {
        ownAfterQuote = true;
      }
    }
  }
  const latest = text.slice(0, idx).trim();
  if (!latest) return { latest: text, quoted: "" };
  return { latest, quoted: text.slice(idx).trim() };
}

/** O email tem uma parte text/plain própria (não anexo)? */
function hasPlainPart(node?: MessageStructureObject): boolean {
  if (!node) return false;
  const type = (node.type || "").toLowerCase();
  if (type === "message/rfc822") return false;
  if (node.childNodes?.length) return node.childNodes.some(hasPlainPart);
  return type === "text/plain" && (node.disposition || "").toLowerCase() !== "attachment";
}

function htmlAsText(html: string): string {
  return htmlToText(html, {
    wordwrap: false,
    selectors: [
      { selector: "img", format: "skip" },
      { selector: "a", options: { ignoreHref: true } },
      { selector: "table", format: "dataTable" },
    ],
  });
}

/** Texto do email: a parte text/plain, ou o HTML convertido quando não há texto simples. */
export function bodyText(parsed: ParsedMail, structure?: MessageStructureObject): string {
  const plain = cleanText(parsed.text);
  const html = typeof parsed.html === "string" ? parsed.html : "";
  if (html && (!plain || (structure && !hasPlainPart(structure)))) {
    try {
      const converted = cleanText(htmlAsText(html));
      if (converted) return converted;
    } catch {
      /* fica o texto do mailparser */
    }
  }
  return plain;
}

export { parseSource };

// ---------------------------------------------------------------------------
// Ferramentas

async function mailFolders(cred: MailboxCred): Promise<McpResult> {
  return withClient(cred, async (c) => {
    const list = await c.list({ statusQuery: { messages: true, unseen: true } });
    const rows = list
      .filter(isSelectable)
      .sort((a, b) =>
        a.path.toUpperCase() === "INBOX" ? -1 : b.path.toUpperCase() === "INBOX" ? 1 : a.path.localeCompare(b.path),
      )
      .map((f) => {
        const st = f.status;
        const counts = st ? ` · ${st.messages ?? "?"} emails, ${st.unseen ?? 0} por ler` : "";
        return `${folderLabel(f)}${f.specialUse ? ` [${f.specialUse}]` : ""}${counts}`;
      });
    return ok(
      `Caixa ${cred.address}${cred.storeName ? ` (${cred.storeName})` : ""} · agora ${fmtDate(new Date())} (hora de Lisboa)\n${rows.join("\n")}`,
    );
  });
}

async function mailList(cred: MailboxCred, args: Json): Promise<McpResult> {
  const limit = num(args.limit, 60, 0, 200);
  const offset = num(args.offset, 0, 0, 100_000);
  const newestFirst = /^(recentes|desc|newest)/i.test(String(args.order ?? ""));
  const olderThan = args.older_than_minutes === undefined ? 0 : num(args.older_than_minutes, 0, 0, 525_600);
  return withClient(cred, async (c) => {
    const { folder } = await getFolder(c, args.folder);
    const lock = await c.getMailboxLock(folder.path, { readOnly: true });
    try {
      const q: SearchObject = { all: true };
      if (args.unseen_only === true) q.seen = false;
      if (args.since) q.since = String(args.since);
      let uids = ((await c.search(q, { uid: true })) || []).sort((a, b) => a - b);
      const totalInFolder = uids.length;
      if (olderThan > 0 && uids.length) {
        const cutoff = Date.now() - olderThan * 60_000;
        const dated = await c.fetchAll(uids.slice(-2000), { uid: true, internalDate: true }, { uid: true });
        const keep = new Set(
          dated
            .filter((m) => {
              const t = m.internalDate ? new Date(m.internalDate).getTime() : 0;
              return t > 0 && t <= cutoff;
            })
            .map((m) => m.uid),
        );
        uids = uids.filter((u) => keep.has(u));
      }
      const total = uids.length;
      const ordered = newestFirst ? [...uids].reverse() : uids;
      const page = ordered.slice(offset, offset + limit);
      const head =
        `${folderLabel(folder)} · ${totalInFolder} emails nesta pasta` +
        (args.unseen_only === true || args.since || olderThan ? ` · ${total} correspondem ao filtro` : "") +
        (olderThan ? ` (há mais de ${olderThan} min)` : "") +
        ` · agora ${fmtDate(new Date())} (hora de Lisboa)`;
      if (!page.length) return ok(`${head}\n(nenhum email${limit === 0 ? " listado: limit=0" : ""})`);
      const msgs = await c.fetchAll(
        page,
        { uid: true, envelope: true, flags: true, internalDate: true, size: true, bodyStructure: true },
        { uid: true },
      );
      const byUid = new Map(msgs.map((m) => [m.uid, m]));
      const lines = page.map((u) => byUid.get(u)).filter(Boolean).map((m) => listLine(m!));
      const more = total - (offset + page.length);
      return ok(
        `${head}\nA mostrar ${offset + 1}–${offset + page.length} de ${total}, ${newestFirst ? "mais recentes" : "mais antigos"} primeiro${
          more > 0 ? ` (faltam ${more}: repetir com offset=${offset + page.length})` : ""
        }\n${lines.join("\n")}`,
      );
    } finally {
      lock.release();
    }
  });
}

async function mailRead(cred: MailboxCred, args: Json): Promise<McpResult> {
  const uids = parseUids(args.uids ?? args.uid).slice(0, 15);
  if (!uids.length) throw new MailError("Indique 'uids' (lista de números de mail_list).");
  const maxChars = num(args.max_chars, 6000, 500, 60_000);
  const full = args.full === true;
  const started = Date.now();
  return withClient(cred, async (c) => {
    const { folder } = await getFolder(c, args.folder);
    const lock = await c.getMailboxLock(folder.path, { readOnly: true });
    try {
      const metas = await c.fetchAll(
        uids,
        { uid: true, envelope: true, flags: true, internalDate: true, size: true, bodyStructure: true },
        { uid: true },
      );
      const byUid = new Map(metas.map((m) => [m.uid, m]));
      const out: string[] = [];
      const pending: number[] = [];
      for (const uid of uids) {
        const meta = byUid.get(uid);
        if (!meta) {
          out.push(`=== uid ${uid}: não existe em ${folder.path} (pode ter sido movido).`);
          continue;
        }
        if (Date.now() - started > TIME_BUDGET_MS) {
          pending.push(uid);
          continue;
        }
        out.push(await readOne(c, folder, meta, maxChars, full));
      }
      if (pending.length) {
        out.push(`=== Tempo esgotado nesta chamada: ler de novo os uids ${pending.join(", ")}.`);
      }
      return ok(out.join("\n\n"));
    } finally {
      lock.release();
    }
  });
}

async function readOne(
  c: ImapFlow,
  folder: ListResponse,
  meta: FetchMessageObject,
  maxChars: number,
  full: boolean,
): Promise<string> {
  const flags = meta.flags ?? new Set<string>();
  const head: string[] = [
    `=== uid ${meta.uid} · pasta ${folder.path} · webmail ${webmailPath(folder.path, meta.uid)}`,
    `Recebido: ${fmtDate(meta.internalDate ?? meta.envelope?.date)} (hora de Lisboa) · ${flags.has("\\Seen") ? "lido" : "por ler"}${
      flags.has("\\Answered") ? " · respondido" : ""
    } · ${kb(meta.size)}`,
    `De: ${addrOf(meta.envelope?.from) || "?"}`,
    `Para: ${addrOf(meta.envelope?.to) || "?"}${meta.envelope?.cc?.length ? ` · Cc: ${addrOf(meta.envelope.cc)}` : ""}`,
  ];
  const replyTo = addrOf(meta.envelope?.replyTo);
  if (replyTo && replyTo !== addrOf(meta.envelope?.from)) head.push(`Responder para: ${replyTo}`);
  head.push(`Assunto: ${meta.envelope?.subject ?? "(sem assunto)"}`);
  if (meta.envelope?.messageId) head.push(`Message-ID: ${meta.envelope.messageId}`);
  if (meta.envelope?.inReplyTo) head.push(`Em resposta a: ${meta.envelope.inReplyTo}`);

  const opened = await openMessage(c, meta, MAX_SOURCE_BYTES).catch((e) => {
    if ((meta.size ?? 0) <= MAX_SOURCE_BYTES) throw e;
    return null; // email grande e mal formado: fica o que se sabe dele
  });
  if (!opened) {
    const s = structureSummary(meta.bodyStructure);
    head.push(`Não foi possível descarregar o conteúdo (${s.images} fotografias, ${s.files} anexos): abrir no webmail.`);
    return head.join("\n");
  }
  const { parsed, files: attachments } = opened;
  const refs = parsed.references;
  if (refs) {
    const list = Array.isArray(refs) ? refs : [refs];
    if (list.length) head.push(`Referências: ${list.length} (primeira ${list[0]})`);
  }

  const files: string[] = [];
  const forwardedParts: string[] = [];
  let photos = 0;
  for (let i = 0; i < attachments.length; i++) {
    const a = attachments[i];
    const type = (a.contentType || "").toLowerCase();
    if (type === "message/rfc822") {
      try {
        const inner = await parseSource(a.content);
        forwardedParts.push(
          `--- Email reencaminhado em anexo [${i}] · De: ${parsedAddr(inner.from) || "?"} · Data: ${fmtDate(inner.date)} · Assunto: ${
            inner.subject ?? ""
          }\n${clip(bodyText(inner), full ? 30_000 : 4000, "; pedir com full=true")}`,
        );
      } catch {
        files.push(`[${i}] email em anexo (não foi possível ler)`);
      }
      continue;
    }
    const inline = a.related || (a.contentDisposition || "").toLowerCase() === "inline";
    const isPhoto = isPhotoAttachment(a);
    if (isPhoto) photos++;
    if (inline && type.startsWith("image/") && a.size < MIN_PHOTO_BYTES) continue; // logótipos de assinaturas
    const heic = isHeic(type, a.filename, a.content) ? ", HEIC: mail_attachment converte para JPG" : "";
    files.push(`[${i}] ${a.filename || "(sem nome)"} (${type || "?"}, ${kb(a.size)}${inline ? ", no corpo" : ""}${heic})`);
  }
  if (files.length) head.push(`Anexos: ${files.join(" · ")}`);
  if (photos) head.push(`Fotografias: ${photos} (ver com mail_attachment)`);

  const text = bodyText(parsed, meta.bodyStructure);
  const parts: string[] = [head.join("\n")];
  if (!text && parsed.textConversionError) {
    parts.push("--- Texto\n(não foi possível converter o HTML em texto: abrir no webmail)");
  } else {
    const { latest, quoted } = splitQuoted(text);
    parts.push(`--- Texto\n${clip(latest || "(vazio)", maxChars, "; pedir com max_chars maior")}`);
    if (quoted) {
      parts.push(
        `--- Citado (${quoted.length} caracteres${full ? "" : ", início"})\n${clip(quoted, full ? 30_000 : 1200, "; pedir com full=true")}`,
      );
    }
  }
  parts.push(...forwardedParts);
  return parts.join("\n");
}

async function mailAttachment(cred: MailboxCred, args: Json): Promise<McpResult> {
  const uid = parseUids(args.uid)[0];
  if (!uid) throw new MailError("Indique 'uid'.");
  const index = num(args.index, -1, -1, 500);
  const maxPx = num(args.max_px, 1280, 200, 3000);
  const started = Date.now();
  return withClient(cred, async (c) => {
    const { folder } = await getFolder(c, args.folder);
    const lock = await c.getMailboxLock(folder.path, { readOnly: true });
    try {
      const meta = await c.fetchOne(String(uid), { uid: true, size: true, bodyStructure: true }, { uid: true });
      const opened = meta ? await openMessage(c, meta, MAX_SOURCE_BYTES) : null;
      if (!meta) throw new MailError(`uid ${uid} não existe em ${folder.path}.`);
      if (!opened) throw new MailError(`Não foi possível descarregar o email uid ${uid}: abrir no webmail.`);
      const atts = opened.files;
      const wanted =
        index >= 0
          ? [index]
          : atts
              .map((a, i) => ({ a, i }))
              .filter(({ a }) => isPhotoAttachment(a))
              .map(({ i }) => i)
              .slice(0, 6);
      if (!wanted.length) return ok(`uid ${uid}: sem fotografias. Anexos: ${atts.length}.`);
      const content: McpContent[] = [];
      for (const [n, i] of wanted.entries()) {
        if (n && Date.now() - started > TIME_BUDGET_MS) {
          content.push({ type: "text", text: `Tempo esgotado nesta chamada: pedir com index ${wanted.slice(n).join(", ")}, um de cada vez.` });
          break;
        }
        const a = atts[i];
        if (!a) {
          content.push({ type: "text", text: `[${i}] não existe (o email tem ${atts.length} anexos).` });
          continue;
        }
        const type = (a.contentType || "").toLowerCase();
        const label = `[${i}] ${a.filename || "(sem nome)"} (${type}, ${kb(a.size)})`;
        const data = await loadFile(c, uid, a);
        if (!data) {
          content.push({ type: "text", text: `${label}: não foi possível descarregar; ver no webmail.` });
        } else if (type.startsWith("image/") || isHeic(type, a.filename, data)) {
          const img = await toViewableImage(data, type, maxPx, a.filename);
          if (img) {
            content.push({ type: "text", text: label });
            content.push({ type: "image", data: img.data, mimeType: img.mimeType });
          } else {
            content.push({ type: "text", text: `${label}: formato que não dá para converter aqui; ver no webmail.` });
          }
        } else if (type.startsWith("text/")) {
          content.push({ type: "text", text: `${label}\n${clip(cleanText(data.toString("utf8")), 20_000)}` });
        } else if (isPdf(type, a.filename, data)) {
          content.push(...(await pdfContent(data, label, maxPx)));
        } else {
          content.push({ type: "text", text: `${label}: não é imagem, texto nem PDF; abrir no webmail.` });
        }
      }
      return { content, isError: false };
    } finally {
      lock.release();
    }
  });
}

async function pdfContent(data: Buffer, label: string, maxPx: number): Promise<McpContent[]> {
  const pdf = await readPdf(data, maxPx).catch(() => null);
  if (!pdf) return [{ type: "text", text: `${label}: não foi possível ler este PDF (estragado ou com palavra-passe); abrir no webmail.` }];
  const out: McpContent[] = [{ type: "text", text: `${label} · ${pdf.pages} ${pdf.pages === 1 ? "página" : "páginas"}\n${clip(cleanText(pdf.text), 20_000)}`.trim() }];
  for (const img of pdf.images) {
    out.push({ type: "text", text: `Imagem da página ${img.page}` });
    out.push({ type: "image", data: img.data.toString("base64"), mimeType: img.mimeType });
  }
  if (pdf.missing.length) {
    out.push({ type: "text", text: `Atenção: página(s) ${pdf.missing.join(", ")} podem ter mais do que se mostra aqui (imagens por abrir ou para lá do limite); se fizerem falta, abrir no webmail.` });
  }
  return out;
}

async function toViewableImage(
  buf: Buffer,
  type: string,
  maxPx: number,
  filename?: string,
): Promise<{ data: string; mimeType: string } | null> {
  const out = await photoToJpeg(buf, { type, filename, maxPx, quality: 78 });
  if (out) return { data: out.data.toString("base64"), mimeType: out.mimeType };
  if (/^image\/(jpeg|png|gif|webp)$/.test(type) && buf.length <= 3_500_000) {
    return { data: buf.toString("base64"), mimeType: type };
  }
  return null;
}

async function mailSearch(cred: MailboxCred, args: Json): Promise<McpResult> {
  const q: SearchObject = {};
  const email = String(args.email ?? "").trim();
  if (email) q.or = [{ from: email }, { to: email }, { cc: email }];
  if (args.from) q.from = String(args.from);
  if (args.to) q.to = String(args.to);
  if (args.subject) q.subject = String(args.subject);
  if (args.text) q.text = String(args.text);
  if (args.since) q.since = String(args.since);
  if (args.before) q.before = String(args.before);
  if (!Object.keys(q).length) {
    throw new MailError("Indique pelo menos um critério: email, from, to, subject, text, since ou before.");
  }
  const limit = num(args.limit, 40, 1, 100);
  const includeTrash = args.include_trash === true;
  const wantedFolders = Array.isArray(args.folders) ? (args.folders as unknown[]).map(String) : [];
  const started = Date.now();
  return withClient(cred, async (c) => {
    const list = await c.list();
    let folders = list.filter(isSelectable);
    if (wantedFolders.length && !wantedFolders.some((f) => /^(all|todas)$/i.test(f))) {
      folders = wantedFolders
        .map((f) => resolveFolder(list, f))
        .filter((f): f is ListResponse => Boolean(f));
    } else {
      folders = folders.filter(
        (f) => f.specialUse !== "\\Drafts" && (includeTrash || (f.specialUse !== "\\Trash" && f.specialUse !== "\\Junk")),
      );
    }
    const found: Array<{ folder: ListResponse; m: FetchMessageObject }> = [];
    const counts: string[] = [];
    const skipped: string[] = [];
    for (const f of folders) {
      if (Date.now() - started > TIME_BUDGET_MS) {
        skipped.push(f.path);
        continue;
      }
      const lock = await c.getMailboxLock(f.path, { readOnly: true });
      try {
        const uids = ((await c.search(q, { uid: true })) || []).sort((a, b) => a - b);
        if (!uids.length) continue;
        counts.push(`${f.path}: ${uids.length}`);
        const msgs = await c.fetchAll(
          uids.slice(-limit),
          { uid: true, envelope: true, flags: true, internalDate: true, bodyStructure: true },
          { uid: true },
        );
        for (const m of msgs) found.push({ folder: f, m });
      } finally {
        lock.release();
      }
    }
    found.sort((a, b) => {
      const ta = a.m.internalDate ? new Date(a.m.internalDate).getTime() : 0;
      const tb = b.m.internalDate ? new Date(b.m.internalDate).getTime() : 0;
      return tb - ta;
    });
    const lines = found.slice(0, limit).map(
      ({ folder, m }) =>
        `${folder.path} · ${listLine(m)}${m.envelope?.to?.length ? ` · para ${addrOf(m.envelope.to)}` : ""}`,
    );
    return ok(
      [
        `Pesquisa em ${folders.length - skipped.length} pastas: ${counts.length ? counts.join(" · ") : "nada encontrado"}`,
        skipped.length ? `Sem tempo para: ${skipped.join(", ")} (repetir só com essas em 'folders').` : "",
        lines.length ? `Mais recentes primeiro (até ${limit}):\n${lines.join("\n")}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
    );
  });
}

async function mailMove(cred: MailboxCred, args: Json): Promise<McpResult> {
  const uids = parseUids(args.uids ?? args.uid);
  if (!uids.length) throw new MailError("Indique 'uids'.");
  const dest = String(args.to ?? "").trim();
  if (!dest) throw new MailError("Indique a pasta de destino em 'to'.");
  if (args.confirm !== true) {
    return ok(
      `PRÉ-VISUALIZAÇÃO (nada movido): ${uids.length} email(s) de ${String(args.folder ?? "INBOX")} para «${dest}» na caixa ${cred.address}. Repita com confirm=true.`,
    );
  }
  const markSeen = args.seen !== false;
  return withClient(cred, async (c) => {
    const { folder, list } = await getFolder(c, args.folder);
    let target = resolveFolder(list, dest);
    let created = false;
    if (!target) {
      if (args.create_missing !== true) {
        throw new MailError(
          `A pasta «${dest}» não existe (usar create_missing=true para a criar). Pastas: ${list
            .filter(isSelectable)
            .map((x) => x.path)
            .join(" | ")}`,
        );
      }
      await c.mailboxCreate(dest);
      created = true;
      target = resolveFolder(await c.list(), dest);
      if (!target) throw new MailError(`Não foi possível criar a pasta «${dest}».`);
    }
    if (target.path === folder.path) return ok(`Os emails já estão em ${folder.path}.`);
    const lock = await c.getMailboxLock(folder.path);
    try {
      const present = ((await c.search({ uid: uids.join(",") }, { uid: true })) || []).sort((a, b) => a - b);
      const missing = uids.filter((u) => !present.includes(u));
      if (!present.length) {
        return fail(`Nenhum dos uids ${uids.join(", ")} está em ${folder.path} (já movidos?).`);
      }
      if (markSeen) await c.messageFlagsAdd(present, ["\\Seen"], { uid: true });
      const res = await c.messageMove(present, target.path, { uid: true });
      if (!res) throw new MailError("O servidor não confirmou a mudança de pasta.");
      const map = res.uidMap;
      const lines = present.map((u) => {
        const nu = map?.get(u);
        return nu
          ? `uid ${u} → ${target!.path} uid ${nu} · webmail ${webmailPath(target!.path, nu)}`
          : `uid ${u} → ${target!.path} (uid novo desconhecido: procurar com mail_search)`;
      });
      return ok(
        [
          `${created ? `Pasta criada: ${target.path}. ` : ""}Movidos ${present.length} email(s) de ${folder.path} para ${target.path}${
            markSeen ? " (marcados como lidos)" : ""
          }.`,
          ...lines,
          missing.length ? `Não estavam em ${folder.path}: ${missing.join(", ")}.` : "",
        ]
          .filter(Boolean)
          .join("\n"),
      );
    } finally {
      lock.release();
    }
  });
}

async function mailMark(cred: MailboxCred, args: Json): Promise<McpResult> {
  const uids = parseUids(args.uids ?? args.uid);
  if (!uids.length) throw new MailError("Indique 'uids'.");
  if (typeof args.seen !== "boolean" && typeof args.flagged !== "boolean") {
    throw new MailError("Indique seen (true/false) e/ou flagged (true/false).");
  }
  if (args.confirm !== true) {
    return ok(`PRÉ-VISUALIZAÇÃO (nada alterado): ${uids.length} email(s). Repita com confirm=true.`);
  }
  return withClient(cred, async (c) => {
    const { folder } = await getFolder(c, args.folder);
    const lock = await c.getMailboxLock(folder.path);
    try {
      const changes: string[] = [];
      if (typeof args.seen === "boolean") {
        if (args.seen) await c.messageFlagsAdd(uids, ["\\Seen"], { uid: true });
        else await c.messageFlagsRemove(uids, ["\\Seen"], { uid: true });
        changes.push(args.seen ? "lidos" : "por ler");
      }
      if (typeof args.flagged === "boolean") {
        if (args.flagged) await c.messageFlagsAdd(uids, ["\\Flagged"], { uid: true });
        else await c.messageFlagsRemove(uids, ["\\Flagged"], { uid: true });
        changes.push(args.flagged ? "marcados" : "sem marca");
      }
      return ok(`${uids.length} email(s) em ${folder.path}: ${changes.join(" e ")}.`);
    } finally {
      lock.release();
    }
  });
}

// ---------------------------------------------------------------------------

const MAILBOX_PROP = {
  type: "string",
  description: "Endereço da caixa (ex. info@rivasylt.it) ou nome da loja.",
};
const FOLDER_PROP = {
  type: "string",
  description: "Pasta: caminho (ex. INBOX.A aguardar cliente) ou nome (ex. A aguardar cliente, Lixo, Enviados). Omissão: INBOX.",
};
const UIDS_PROP = { type: "array", items: { type: "number" } };

export const MAIL_TOOLS = [
  {
    name: "mail_folders",
    description:
      "Caixa de email da loja por IMAP: lista as pastas com o número de emails e de emails por ler. Serve também para testar o acesso.",
    inputSchema: {
      type: "object",
      properties: { mailbox: MAILBOX_PROP },
      required: ["mailbox"],
    },
  },
  {
    name: "mail_list",
    description:
      "Lista os emails de uma pasta (uid, data em hora de Lisboa, remetente, assunto, por ler, respondido, fotografias e anexos). " +
      "Por omissão INBOX, mais antigos primeiro, até 60. 'unseen_only', 'since' (AAAA-MM-DD), 'older_than_minutes', 'order'='recentes', " +
      "'limit' (0 = só contar) e 'offset'. Não marca nada como lido.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        folder: FOLDER_PROP,
        unseen_only: { type: "boolean" },
        since: { type: "string" },
        older_than_minutes: { type: "number" },
        order: { type: "string" },
        limit: { type: "number" },
        offset: { type: "number" },
      },
      required: ["mailbox"],
    },
  },
  {
    name: "mail_read",
    description:
      "Lê até 15 emails de uma pasta pelos uids: cabeçalhos (De, Para, Assunto, Message-ID), texto completo da mensagem nova, " +
      "início do texto citado, emails reencaminhados em anexo, lista de anexos e número de fotografias, e o caminho do webmail " +
      "(https://mail.hostinger.com/<n.º da caixa>/ + caminho) para photosLink. 'full'=true traz o citado inteiro. Não marca como lido.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        folder: FOLDER_PROP,
        uids: UIDS_PROP,
        max_chars: { type: "number" },
        full: { type: "boolean" },
      },
      required: ["mailbox", "uids"],
    },
  },
  {
    name: "mail_attachment",
    description:
      "Mostra as fotografias de um email (reduzidas a 1280 px e convertidas para JPG, também as HEIC do iPhone) ou o anexo 'index' (número da lista de anexos de mail_read). " +
      "De um PDF devolve o texto ou, se foi digitalizado, as páginas como imagem. Sem 'index' devolve até 6 fotografias.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        folder: FOLDER_PROP,
        uid: { type: "number" },
        index: { type: "number" },
        max_px: { type: "number" },
      },
      required: ["mailbox", "uid"],
    },
  },
  {
    name: "mail_search",
    description:
      "Pesquisa em todas as pastas da caixa (menos Lixo, Spam e Rascunhos, salvo include_trash=true): 'email' (remetente ou destinatário), " +
      "'from', 'to', 'subject', 'text' (cabeçalhos e corpo, ex. número de encomenda ou de rastreio), 'since'/'before' (AAAA-MM-DD). " +
      "'folders' limita as pastas. Devolve pasta, uid, data, remetente e assunto, mais recentes primeiro.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        email: { type: "string" },
        from: { type: "string" },
        to: { type: "string" },
        subject: { type: "string" },
        text: { type: "string" },
        since: { type: "string" },
        before: { type: "string" },
        folders: { type: "array", items: { type: "string" } },
        include_trash: { type: "boolean" },
        limit: { type: "number" },
      },
      required: ["mailbox"],
    },
  },
  {
    name: "mail_move",
    description:
      "Move emails (uids) de 'folder' para a pasta 'to' e marca-os como lidos (seen=false para não marcar). 'create_missing'=true cria a pasta " +
      "se não existir. Devolve os uids novos e o caminho do webmail de cada um. Nunca apaga: o Lixo é só uma pasta. Requer confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        folder: FOLDER_PROP,
        uids: UIDS_PROP,
        to: { type: "string" },
        create_missing: { type: "boolean" },
        seen: { type: "boolean" },
        confirm: { type: "boolean" },
      },
      required: ["mailbox", "uids", "to"],
    },
  },
  {
    name: "mail_mark",
    description: "Marca emails (uids) como lidos ou por ler (seen) e com ou sem estrela (flagged). Requer confirm=true.",
    inputSchema: {
      type: "object",
      properties: {
        mailbox: MAILBOX_PROP,
        folder: FOLDER_PROP,
        uids: UIDS_PROP,
        seen: { type: "boolean" },
        flagged: { type: "boolean" },
        confirm: { type: "boolean" },
      },
      required: ["mailbox", "uids"],
    },
  },
];

/** Executa uma ferramenta mail_* com credenciais já resolvidas. */
export async function runMailTool(cred: MailboxCred, name: string, args: Json): Promise<McpResult> {
  try {
    switch (name) {
      case "mail_folders":
        return await mailFolders(cred);
      case "mail_list":
        return await mailList(cred, args);
      case "mail_read":
        return await mailRead(cred, args);
      case "mail_attachment":
        return await mailAttachment(cred, args);
      case "mail_search":
        return await mailSearch(cred, args);
      case "mail_move":
        return await mailMove(cred, args);
      case "mail_mark":
        return await mailMark(cred, args);
      default:
        return fail(`Ferramenta desconhecida: ${name}`);
    }
  } catch (e) {
    if (e instanceof MailError) return fail(e.message);
    return fail(`Erro na caixa de email: ${e instanceof Error ? e.message : "desconhecido"}`);
  }
}
