import "server-only";
import { connectToDatabase } from "@/lib/db";
import { decrypt } from "@/lib/crypto";
import { WorkspaceAccessCredential } from "@/models/WorkspaceAccessCredential";
import { Store } from "@/models/Store";
import { READ_TOOLS, recordMailboxRead } from "@/lib/mailbox-reads";
import { loadPause } from "@/lib/automation-pause";
import { pauseNotice } from "@/lib/automation-pause-core";
import { ownerWorkspaceId } from "@/lib/owner-workspace";
import { mailboxRoutine } from "@/lib/automations-core";
import { storesOfMailbox } from "@/lib/mail/case-send-core";
import {
  BLOCKED_MAILBOX,
  MAIL_TOOLS,
  MailError,
  fail,
  parseHost,
  runMailTool,
  type MailboxCred,
  type McpResult,
} from "@/lib/mail/imap-tools";

/**
 * Caixas de email das lojas para o conector MCP (ferramentas mail_*).
 * As palavras-passe vêm do cofre de acessos da app (categoria "email"), são
 * desencriptadas só aqui, no servidor, e nunca saem nas respostas.
 */

export { MAIL_TOOLS };

type Json = Record<string, unknown>;

function alnum(s: string) {
  return s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function safeDecrypt(payload: string | null | undefined) {
  if (!payload?.trim()) return "";
  try {
    return decrypt(payload).trim();
  } catch {
    return "";
  }
}

const NO_CREDS =
  "Caixa sem credenciais: o Emanuel tem de guardar a palavra-passe desta caixa no cofre de acessos da app " +
  "(Definições, categoria «Email / conta», utilizador = endereço completo, loja associada). Até lá, usar o webmail.";

export async function resolveMailbox(arg: unknown): Promise<MailboxCred> {
  const wanted = String(arg ?? "").trim();
  if (!wanted) {
    throw new MailError(
      "Indique a caixa em 'mailbox': o endereço (ex. info@rivasylt.it) ou o nome da loja.",
    );
  }
  if (BLOCKED_MAILBOX.test(wanted)) {
    throw new MailError("Caixa bloqueada: as rotinas não mexem na Alma Vicentina.");
  }
  await connectToDatabase();
  const rows = await WorkspaceAccessCredential.find({
    workspaceId: await ownerWorkspaceId(),
    category: "email",
    deletedAt: null,
  })
    .sort({ updatedAt: -1 })
    .lean();
  const storeIds = rows
    .map((r) => r.storeId)
    .filter((x): x is NonNullable<typeof x> => Boolean(x));
  const stores = storeIds.length
    ? await Store.find({ _id: { $in: storeIds } }, { name: 1, shopDomain: 1 }).lean()
    : [];
  const storeById = new Map(stores.map((s) => [String(s._id), s]));

  const entries = rows
    .map((r) => {
      const store = r.storeId ? storeById.get(String(r.storeId)) : undefined;
      return {
        row: r,
        address: safeDecrypt(r.usernameEncrypted).toLowerCase(),
        storeName: (store?.name as string | undefined) ?? null,
        shopDomain: (store?.shopDomain as string | undefined) ?? null,
      };
    })
    .filter((e) => e.address.includes("@"));

  const w = wanted.toLowerCase();
  let matches = entries.filter((e) => e.address === w);
  if (!matches.length && !w.includes("@")) {
    const a = alnum(wanted);
    if (a.length >= 4) {
      matches = entries.filter((e) => {
        const names = [
          e.storeName,
          e.shopDomain?.replace(/\.myshopify\.com$/i, ""),
          e.row.title,
          e.address.split("@")[1]?.replace(/\.[a-z]{2,}$/i, ""),
        ]
          .filter(Boolean)
          .map((x) => alnum(String(x)));
        return names.some((n) => n.length >= 4 && (n === a || a.startsWith(n) || n.startsWith(a)));
      });
    }
  }
  const distinct = [...new Map(matches.map((e) => [e.address, e])).values()];
  if (!distinct.length) {
    const known = entries
      .filter((e) => !BLOCKED_MAILBOX.test(e.address) && !BLOCKED_MAILBOX.test(e.storeName ?? ""))
      .map((e) => e.address);
    throw new MailError(
      `${NO_CREDS}${known.length ? ` Caixas com credenciais: ${known.join(", ")}.` : ""}`,
    );
  }
  if (distinct.length > 1) {
    throw new MailError(
      `Mais de uma caixa corresponde a «${wanted}»: ${distinct
        .map((e) => e.address)
        .join(", ")}. Indique o endereço completo.`,
    );
  }
  const e = distinct[0];
  if (BLOCKED_MAILBOX.test(e.address) || BLOCKED_MAILBOX.test(e.storeName ?? "")) {
    throw new MailError("Caixa bloqueada: as rotinas não mexem na Alma Vicentina.");
  }
  const password = safeDecrypt(e.row.passwordEncrypted);
  if (!password) {
    throw new MailError(
      `Não foi possível ler a palavra-passe guardada para ${e.address}: o Emanuel tem de a guardar de novo no cofre.`,
    );
  }
  const { host, port } = parseHost(e.row.url ?? "");
  return { address: e.address, password, host, port, storeName: e.storeName, workspaceId: e.row.workspaceId ? String(e.row.workspaceId) : null };
}

export async function callMailTool(name: string, args: Json): Promise<McpResult> {
  let cred: MailboxCred;
  try {
    cred = await resolveMailbox(args.mailbox);
  } catch (e) {
    if (e instanceof MailError) return fail(e.message);
    return fail(`Erro ao ler as credenciais da caixa: ${e instanceof Error ? e.message : "desconhecido"}`);
  }
  // Leitura desta caixa parada na página Automações. Procurar e abrir um email continuam: outras tarefas precisam deles.
  const routine = name === "mail_list" || name === "mail_folders" ? mailboxRoutine(storesOfMailbox(cred.address)) : null;
  const pause = routine ? await loadPause(routine) : null;
  if (pause?.paused) return fail(pauseNotice(pause));
  const result = await runMailTool(cred, name, args);
  if (READ_TOOLS.has(name) && !result.isError) {
    await recordMailboxRead(cred.workspaceId, cred.address, cred.storeName);
  }
  return result;
}
