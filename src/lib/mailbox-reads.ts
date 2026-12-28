import "server-only";
import { connectToDatabase } from "@/lib/db";
import { isLate, routineOf } from "@/lib/automations-core";
import { senderOf } from "@/lib/mail/case-send-core";
import { MailboxRead } from "@/models/MailboxRead";
import { lastReadSummary, type MailboxReadView } from "@/lib/mailbox-read-summary";

/** Ferramentas que contam como «a rotina leu a caixa». */
export const READ_TOOLS = new Set(["mail_list", "mail_search"]);

/** Grava a hora da leitura. Nunca falha a ferramenta por causa disto. */
export async function recordMailboxRead(
  workspaceId: unknown,
  address: string,
  storeName: string | null | undefined,
  at = new Date(),
): Promise<void> {
  if (!workspaceId || !address) return;
  try {
    await connectToDatabase();
    await MailboxRead.updateOne(
      { workspaceId, address },
      { $set: { readAt: at, storeName: storeName ?? "" } },
      { upsert: true },
    );
  } catch {
    /* o registo é só informativo */
  }
}

/** O aviso segue as horas marcadas, por isso não aparece de noite nem nos intervalos normais do dia. */
export async function loadMailboxReads(workspaceId: string, now = new Date()) {
  await connectToDatabase();
  const rows = await MailboxRead.find({ workspaceId }).lean();
  const views: MailboxReadView[] = rows.map((r) => ({
    address: r.address,
    storeName: r.storeName ?? "",
    readAt: r.readAt.toISOString(),
  }));
  return lastReadSummary(views, senderOf("rivasylt-it")!.mailbox, (last) => isLate(routineOf("caixa_rivasylt")!, last, now));
}
