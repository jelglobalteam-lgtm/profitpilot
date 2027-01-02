import "server-only";
import mongoose from "mongoose";
import { loadAsked, type AskedRow } from "@/lib/mia-asked";
import { scanMiaCost } from "@/lib/cost-guard-core";
import { checkCost } from "@/lib/mia-cost";
import { subjects } from "@/lib/mia-asked-core";
import { alreadyTold, costNotice } from "@/lib/mia-cost-core";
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
    await WhatsAppOutbox.updateMany({ workspaceId: wid, kind: "custo", status: { $in: ["por_aprovar", "aprovada"] } }, { $set: { status: "cancelada", error: "De noite não se avisa: segue de manhã." } });
    return;
  }
  // As que saem sem aprovação não entram nesta lista; as seguradas ainda não se podem aprovar.
  const ready = (await loadAsked(wid, now)).items.filter((i) => i.blocking.length === 0 && (i.reminder || ["rascunho", "por_aprovar"].includes(i.status)));
  // Um pedido retido por um custo tem aviso próprio, com o valor e quem o pode autorizar. Uma falha nele não trava o outro.
  const costly = ready.filter((i) => i.key.startsWith("m:") && scanMiaCost(i.text, i.textPt).accepts.length > 0);
  if (costly.length) await queueCostNotice(wid, b.teamChatJid, costly, now).catch((e) => console.error("[whatsapp-ponte] aviso de custo:", e?.message ?? e));
  const waiting = ready.filter((i) => !costly.includes(i));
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

/** Um aviso por pedido retido, mesmo que ele volte como lembrete (Emanuel, 02/01/2027: «de outra forma não aparece na app»). */
async function queueCostNotice(wid: mongoose.Types.ObjectId, teamChatJid: string, costly: AskedRow[], now: Date): Promise<void> {
  const since = new Date(now.getTime() - LOOK_BACK_MS);
  const [told, byHand] = await Promise.all([
    WhatsAppOutbox.distinct("orderKeys", { workspaceId: wid, kind: "custo", status: { $nin: LOST }, createdAt: { $gt: since } }),
    WhatsAppOutbox.find({ workspaceId: wid, chatJid: teamChatJid, kind: { $ne: "custo" }, status: { $nin: LOST }, text: { $regex: "custo à espera", $options: "i" }, createdAt: { $gt: since } }).select("text createdAt").lean(),
  ]);
  const known = new Set(told.map(String));
  const fresh = costly
    .filter((i) => !known.has(i.key) && !alreadyTold(byHand.filter((m) => m.createdAt > i.createdAt).map((m) => m.text), subjects(i.text).orders))
    // O que não couber num aviso vai no da leitura seguinte.
    .slice(0, 8);
  if (!fresh.length) return;
  const checks = await Promise.all(fresh.map((i) => checkCost(wid, i, now)));
  const link = `${appPublicBaseUrl() ?? DEFAULT_APP_URL}/operacao/whatsapp#custos`;
  const r = await requestOutbox({ workspaceId: wid, destino: "equipa", text: costNotice(checks, link), requestedBy: "avisos", reason: "Custo da Mia à espera de autorização", kind: "custo", noticeKeys: fresh.map((i) => i.key) });
  if (!r.ok) throw new Error(r.error);
}
