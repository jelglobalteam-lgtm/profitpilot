import nodemailer from "nodemailer";
import type { FetchMessageObject, ImapFlow, ListResponse, SearchObject } from "imapflow";
import {
  bodyText,
  isSelectable,
  parseSource,
  resolveFolder,
  splitQuoted,
  webmailPath,
  withClient,
  type MailboxCred,
} from "@/lib/mail/imap-tools";
import { isPhotoAttachment } from "@/lib/mail/photos";
import type { CustomerMail } from "@/lib/mail/case-auto-core";
import type { Composed, SentMessage, SmtpResult, Thread, ThreadMessage } from "@/lib/mail/case-send-core";

/** Parte de IMAP e SMTP do envio das respostas aprovadas. As decisões estão em case-send-core.ts. */

const MAX_TEXT_SOURCE = 15 * 1024 * 1024;
const SENT_WINDOW_DAYS = 30;

export type SmtpTarget = { host: string; port: number; secure: boolean; tls?: { rejectUnauthorized?: boolean } };

/** O Hostinger usa imap.hostinger.com para ler e smtp.hostinger.com (465, TLS) para enviar. */
export function smtpTarget(cred: Pick<MailboxCred, "host">): SmtpTarget {
  return { host: cred.host.replace(/^imap\./i, "smtp."), port: 465, secure: true };
}

const sameAddress = (a: string | undefined, b: string) => (a ?? "").trim().toLowerCase() === b.trim().toLowerCase();

function isFrom(m: FetchMessageObject, email: string) {
  return [...(m.envelope?.from ?? []), ...(m.envelope?.replyTo ?? [])].some((x) => sameAddress(x.address, email));
}
function isTo(m: FetchMessageObject, email: string) {
  return (m.envelope?.to ?? []).some((x) => sameAddress(x.address, email));
}
function dateOf(m: FetchMessageObject): Date {
  return new Date(m.internalDate ?? m.envelope?.date ?? 0);
}

async function searchIn(c: ImapFlow, folder: ListResponse, q: SearchObject, last: number): Promise<FetchMessageObject[]> {
  const uids = ((await c.search(q, { uid: true })) || []).sort((a, b) => a - b).slice(-last);
  if (!uids.length) return [];
  return c.fetchAll(uids, { uid: true, envelope: true, internalDate: true, size: true, headers: ["references"] }, { uid: true });
}

function referencesOf(m: FetchMessageObject): string[] {
  const raw = m.headers ? m.headers.toString("utf8") : "";
  return raw.match(/<[^<>\s]+>/g) ?? [];
}

async function contentOf(c: ImapFlow, m: FetchMessageObject): Promise<{ latest: string; quoted: string; files: boolean }> {
  const none = { latest: "", quoted: "", files: false };
  if ((m.size ?? 0) > MAX_TEXT_SOURCE) return none;
  const one = await c.fetchOne(String(m.uid), { uid: true, source: true }, { uid: true });
  if (!one || !one.source) return none;
  const parsed = await parseSource(one.source);
  const files = parsed.attachments.some((a) => a.contentDisposition === "attachment" || !a.contentType.startsWith("image/") || isPhotoAttachment(a));
  return { ...splitQuoted(bodyText(parsed)), files };
}
const textOf = async (c: ImapFlow, m: FetchMessageObject) => (await contentOf(c, m)).latest;

function sentFolder(list: ListResponse[]) {
  return resolveFolder(list, "Enviados") ?? resolveFolder(list, "Sent");
}

export async function readThread(cred: MailboxCred, email: string, now = new Date()): Promise<Thread> {
  return withClient(cred, async (c) => {
    const list = (await c.list()).filter(isSelectable);
    const sentBox = sentFolder(list);
    const received: ThreadMessage[] = [];
    let newest: { folder: ListResponse; m: FetchMessageObject; item: ThreadMessage } | null = null;
    for (const folder of list) {
      if (folder.path === sentBox?.path || folder.specialUse === "\\Drafts" || folder.specialUse === "\\Trash") continue;
      const lock = await c.getMailboxLock(folder.path, { readOnly: true });
      try {
        // O formulário da loja chega de mailer@shopify.com com o cliente em Reply-To.
        const found = await searchIn(c, folder, { or: [{ from: email }, { header: { "reply-to": email } }] }, 25);
        for (const m of found) {
          if (!isFrom(m, email)) continue;
          const item: ThreadMessage = {
            folder: folder.path,
            uid: m.uid,
            date: dateOf(m),
            messageId: m.envelope?.messageId ?? "",
            references: referencesOf(m),
            subject: m.envelope?.subject ?? "",
            text: "",
          };
          received.push(item);
          if (!newest || item.date > newest.item.date) newest = { folder, m, item };
        }
      } finally {
        lock.release();
      }
    }
    if (newest) {
      const lock = await c.getMailboxLock(newest.folder.path, { readOnly: true });
      try {
        newest.item.text = await textOf(c, newest.m);
      } finally {
        lock.release();
      }
    }
    const sent: SentMessage[] = [];
    if (sentBox) {
      const lock = await c.getMailboxLock(sentBox.path, { readOnly: true });
      try {
        const since = new Date(now.getTime() - SENT_WINDOW_DAYS * 86_400_000);
        const found = await searchIn(c, sentBox, { to: email, since }, 8);
        for (const m of found) {
          if (!isTo(m, email)) continue;
          sent.push({
            date: dateOf(m),
            messageId: m.envelope?.messageId ?? "",
            text: await textOf(c, m),
            subject: m.envelope?.subject ?? "",
            references: referencesOf(m),
          });
        }
      } finally {
        lock.release();
      }
    }
    sent.sort((a, b) => a.date.getTime() - b.date.getTime());
    return { received, sent };
  });
}

const CUSTOMER_MAIL_LIMIT = 40;

/**
 * Texto de todos os emails deste cliente na caixa, em todas as pastas (também Lixo e Spam) menos Enviados e Rascunhos.
 * `complete` é false se algum ficou por ler: quem chama não pode concluir que ele nunca pediu uma coisa.
 */
export async function readCustomerMail(cred: MailboxCred, email: string): Promise<CustomerMail> {
  return withClient(cred, async (c) => {
    const list = (await c.list()).filter(isSelectable);
    const sentBox = sentFolder(list);
    const emails: CustomerMail["emails"] = [];
    let complete = true;
    for (const folder of list) {
      if (folder.path === sentBox?.path || folder.specialUse === "\\Drafts") continue;
      const lock = await c.getMailboxLock(folder.path, { readOnly: true });
      try {
        const found = await searchIn(c, folder, { or: [{ from: email }, { header: { "reply-to": email } }] }, CUSTOMER_MAIL_LIMIT);
        if (found.length >= CUSTOMER_MAIL_LIMIT) complete = false;
        for (const m of found) {
          if (!isFrom(m, email)) continue;
          const { latest: text, quoted, files } = await contentOf(c, m);
          if (!text.trim()) complete = false;
          emails.push({ date: dateOf(m), subject: m.envelope?.subject ?? "", text, quoted, files });
        }
      } finally {
        lock.release();
      }
    }
    return { complete, emails };
  });
}

export async function sentByMessageId(cred: MailboxCred, messageId: string): Promise<boolean> {
  return withClient(cred, async (c) => {
    const box = sentFolder(await c.list());
    if (!box) return false;
    const lock = await c.getMailboxLock(box.path, { readOnly: true });
    try {
      const uids = await c.search({ header: { "message-id": messageId } }, { uid: true });
      return Boolean(uids && uids.length);
    } finally {
      lock.release();
    }
  });
}

export type FileAttachment = { filename: string; content: Buffer; contentType?: string };

/** O email completo, igual para enviar e para guardar em Enviados. */
export async function buildRaw(mail: Composed, attachments: FileAttachment[], date = new Date()): Promise<Buffer> {
  const builder = nodemailer.createTransport({ streamTransport: true, buffer: true, newline: "windows" });
  const info = await builder.sendMail({
    from: mail.from,
    to: mail.to,
    subject: mail.subject,
    text: mail.text,
    html: mail.html,
    messageId: mail.messageId,
    inReplyTo: mail.inReplyTo || undefined,
    references: mail.references.length ? mail.references : undefined,
    date,
    attachments,
  });
  return info.message as Buffer;
}

function describe(e: unknown) {
  const x = e as { message?: string; response?: string };
  return String(x?.response || x?.message || "erro desconhecido").replace(/\s+/g, " ").slice(0, 200);
}

export async function smtpSend(
  cred: Pick<MailboxCred, "address" | "password" | "host">,
  raw: Buffer,
  to: string,
  target: SmtpTarget = smtpTarget(cred),
): Promise<SmtpResult> {
  const transport = nodemailer.createTransport({
    host: target.host,
    port: target.port,
    secure: target.secure,
    tls: target.tls,
    auth: { user: cred.address, pass: cred.password },
    connectionTimeout: 12_000,
    greetingTimeout: 10_000,
    socketTimeout: 25_000,
  });
  try {
    // Ligação e palavra-passe primeiro: uma falha aqui é certa, nada saiu.
    try {
      await transport.verify();
    } catch (e) {
      return { ok: false, certain: true, error: describe(e) };
    }
    const info = await transport.sendMail({ envelope: { from: cred.address, to: [to] }, raw });
    const accepted = (info.accepted ?? []).some((a) => sameAddress(a, to));
    return accepted ? { ok: true } : { ok: false, certain: true, error: `destinatário recusado: ${info.response ?? ""}` };
  } catch (e) {
    const x = e as { responseCode?: number; code?: string };
    // Só uma recusa explícita do servidor garante que o email não saiu.
    const certain = (x.responseCode ?? 0) >= 400 || x.code === "EENVELOPE" || x.code === "EAUTH";
    return { ok: false, certain, error: describe(e) };
  } finally {
    transport.close();
  }
}

/** Depois do envio: cópia em Enviados, marca de respondido e emails do cliente na pasta certa. */
export async function tidyMailbox(
  cred: MailboxCred,
  raw: Buffer | null,
  received: ThreadMessage[],
  destFolder: string,
): Promise<{ notes: string[]; path: string | null; moved: Map<string, string> }> {
  const notes: string[] = [];
  let path: string | null = null;
  /** Caminho antigo e novo de cada email que mudou de pasta. */
  const movedTo = new Map<string, string>();
  const warn = (what: string, e: unknown) => notes.push(`Aviso: ${what} (${describe(e)}).`);
  try {
    await withClient(cred, async (c) => {
      let list = await c.list();
      if (raw) {
        try {
          const box = sentFolder(list);
          if (!box) throw new Error("pasta Enviados não encontrada");
          await c.append(box.path, raw, ["\\Seen"], new Date());
        } catch (e) {
          warn("o email saiu, mas a cópia não ficou em Enviados", e);
        }
      }
      const target = [...received].sort((a, b) => b.date.getTime() - a.date.getTime())[0];
      let dest = resolveFolder(list, destFolder);
      if (!dest) {
        try {
          await c.mailboxCreate(destFolder);
          list = await c.list();
          dest = resolveFolder(list, destFolder);
        } catch (e) {
          warn(`não foi possível criar a pasta ${destFolder}`, e);
        }
      }
      const waiting = [resolveFolder(list, "INBOX")?.path, resolveFolder(list, "Por aprovar")?.path, target?.folder];
      const byFolder = new Map<string, number[]>();
      for (const m of received) {
        if (!waiting.includes(m.folder) || m.folder === dest?.path) continue;
        byFolder.set(m.folder, [...(byFolder.get(m.folder) ?? []), m.uid]);
      }
      if (target && target.folder === dest?.path) {
        path = webmailPath(target.folder, target.uid);
        byFolder.set(target.folder, []);
      }
      for (const [folder, uids] of byFolder) {
        const lock = await c.getMailboxLock(folder);
        try {
          if (target && target.folder === folder) {
            await c.messageFlagsAdd([target.uid], ["\\Answered", "\\Seen"], { uid: true });
          }
          if (!uids.length || !dest) continue;
          await c.messageFlagsAdd(uids, ["\\Seen"], { uid: true });
          const moved = await c.messageMove(uids, dest.path, { uid: true });
          if (!moved) throw new Error("o servidor não confirmou");
          for (const [from, to] of moved.uidMap ?? []) movedTo.set(webmailPath(folder, from), webmailPath(dest.path, to));
          const uid = target && target.folder === folder ? moved.uidMap?.get(target.uid) : undefined;
          if (uid) path = webmailPath(dest.path, uid);
        } catch (e) {
          warn(`o email do cliente ficou em ${folder}`, e);
        } finally {
          lock.release();
        }
      }
    });
  } catch (e) {
    warn("não foi possível arrumar a caixa", e);
  }
  return { notes, path, moved: movedTo };
}
