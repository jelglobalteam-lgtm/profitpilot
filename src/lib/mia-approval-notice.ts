import "server-only";
import mongoose from "mongoose";
import { loadAsked } from "@/lib/mia-asked";
import { approvalNotice, noticeHours } from "@/lib/mia-approval-notice-core";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { DEFAULT_APP_URL } from "@/lib/team-reminders";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

/** Um aviso cancelado por uma paragem, ou que falhou, não chegou ao grupo. */
const LOST = ["cancelada" as const, "falhou" as const];
const LOOK_BACK_MS = 60 * 86_400_000;

/** Depois de lidos os grupos: põe na fila do grupo da equipa o aviso das mensagens novas à Mia por aprovar, se as houver. */
export async function queueApprovalNotice(b: { workspaceId: unknown; teamChatJid?: string | null; miaChatJid?: string | null }, now: Date): Promise<void> {
  if (!b.teamChatJid || !b.miaChatJid) return;
  const wid = new mongoose.Types.ObjectId(String(b.workspaceId));
  const cancelWaiting = (error: string) =>
    WhatsAppOutbox.updateMany({ workspaceId: wid, kind: "por_aprovar", status: { $in: ["por_aprovar", "aprovada"] } }, { $set: { status: "cancelada", error } });
  if (!noticeHours(now)) {
    // Um que tenha ficado por sair também não sai de noite: cancelado, as mensagens dele contam outra vez de manhã.
    await cancelWaiting("De noite não se avisa: segue de manhã.");
    return;
  }
  // As que saem sem aprovação não entram nesta lista; as seguradas ainda não se podem aprovar.
  const waiting = (await loadAsked(wid, now)).items.filter((i) => i.blocking.length === 0 && (i.reminder || ["rascunho", "por_aprovar"].includes(i.status)));
  // Os envios em conjunto saem sem aprovação; os que voltaram a precisar dela já contam. A lista diária tem aviso próprio.
  const own = await WhatsAppOutbox.find({ workspaceId: wid, chatJid: b.miaChatJid, status: "por_aprovar", kind: "envio_junto" }).select("_id").lean();
  if (!waiting.length && !own.length) return;
  const queued = waiting.filter((i) => i.key.startsWith("f:")).map((i) => new mongoose.Types.ObjectId(i.id));
  const [carriers, told] = await Promise.all([
    WhatsAppOutbox.find({ _id: { $in: queued } }).select("miaMessageIds").lean(),
    WhatsAppOutbox.distinct("orderKeys", { workspaceId: wid, kind: "por_aprovar", status: { $nin: LOST }, createdAt: { $gt: new Date(now.getTime() - LOOK_BACK_MS) } }),
  ]);
  const carries = new Map(carriers.map((c) => [String(c._id), (c.miaMessageIds ?? []).map(String)]));
  const notice = approvalNotice(
    [
      ...waiting.map((i) => ({ key: i.key, reminder: i.reminder, sentAt: i.sentAt, carries: carries.get(i.id) ?? [] })),
      ...own.map((o) => ({ key: `f:${String(o._id)}`, reminder: false, sentAt: null, carries: [] })),
    ],
    new Set(told.map(String)),
    `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/whatsapp`,
  );
  if (!notice) return;
  // Um aviso anterior que ainda não saiu fica substituído por este, que já o inclui.
  await cancelWaiting("Substituído por um aviso mais recente.");
  const r = await requestOutbox({ workspaceId: wid, destino: "equipa", text: notice.text, requestedBy: "avisos", reason: "Mensagens novas para a Mia por aprovar", kind: "por_aprovar", noticeKeys: notice.keys });
  if (!r.ok) throw new Error(r.error);
}
