import "server-only";
import type { Types } from "mongoose";
import { emailSealOk, sealEmail } from "@/lib/approval-seal";
import type { CurrentUser } from "@/lib/auth";
import { assertNotPaused } from "@/lib/automation-pause";
import { adminGqlFor } from "@/lib/collection-build/shopify-admin";
import { connectToDatabase } from "@/lib/db";
import { canTagCustomers, defaultText, readAudience, tagApproved, type EmailText } from "@/lib/email/approval-core";
import type { CsStoreKey } from "@/lib/cs-types";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { normalizeShopDomain } from "@/lib/shopify";
import { requireStoreForUser } from "@/lib/store-scope";
import { CsCase } from "@/models/CsCase";
import { EmailApproval, OPEN_STATUSES, type EmailApprovalDoc, type EmailApprovalStatus } from "@/models/EmailApproval";

/** O único sítio que manda enviar. Fica desligado enquanto a variável não disser «on»: preparar e recusar funcionam na mesma. */
export const emailSendsOn = () => process.env.EMAIL_APPROVAL_SENDS?.trim() === "on";
/** Um envio que passe isto morreu a meio e pode continuar-se. */
const STUCK_MS = 5 * 60_000;

const connect = (user: CurrentUser, storeId: string) => requireStoreForUser(user, storeId, "name shopDomain credentials platform workspaceId");
type ShopStore = Awaited<ReturnType<typeof connect>>;
const gqlOf = (s: ShopStore) => adminGqlFor(s as Parameters<typeof adminGqlFor>[0]);

/** Emails com um caso por resolver nas caixas desta loja. Sem se saber quais são as caixas, não se prepara nada. */
async function openCaseEmails(store: ShopStore): Promise<string[]> {
  const domain = normalizeShopDomain(store.shopDomain ?? "");
  const boxes = Object.keys(SHOP_BY_STORE).filter((k) => SHOP_BY_STORE[k] === domain);
  if (!boxes.length) throw new Error("A app não sabe que casos do atendimento são desta loja, por isso não prepara emails para ela.");
  return (await CsCase.distinct("customerEmail", { store: { $in: boxes as CsStoreKey[] }, deletedAt: null, status: { $ne: "resolvido" } })) as string[];
}

export async function prepareEmail(user: CurrentUser, by: string, storeId: string, t: EmailText): Promise<number> {
  await connectToDatabase();
  const store = await connect(user, storeId);
  if (store.platform !== "shopify") throw new Error("Só para lojas Shopify.");
  const { ids, withCase } = await readAudience(gqlOf(store), await openCaseEmails(store));
  if (!ids.length) throw new Error("Neste momento não há ninguém para receber este email.");
  const set = { ...t, customerIds: ids, withCase, preparedAt: new Date(), preparedBy: by };
  const r = await EmailApproval.updateOne({ storeId: store._id, open: true, status: "proposed" }, { $set: set });
  if (r.matchedCount) return ids.length;
  try {
    await EmailApproval.create({ ...set, storeId: store._id, workspaceId: store.workspaceId });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw new Error("Já há um envio desta loja a meio. Acabe-o ou pare-o primeiro.");
    throw e;
  }
  return ids.length;
}

async function openDoc(user: CurrentUser, id: string): Promise<{ doc: EmailApprovalDoc; store: ShopStore }> {
  await connectToDatabase();
  const doc = await EmailApproval.findOne({ _id: id, workspaceId: user.workspaceId, open: true }).lean<EmailApprovalDoc>();
  if (!doc) throw new Error("Este email já foi decidido. Atualize a página.");
  return { doc, store: await connect(user, String(doc.storeId)) };
}

const sealed = (d: EmailApprovalDoc) => ({ id: String(d._id), storeId: String(d.storeId), subject: d.subject, text: d.text, customerIds: d.customerIds, decidedAt: d.decidedAt });

/** `preparedAt` é o que a pessoa tinha no ecrã: se alguém mudou o texto ou a lista entretanto, o sim não conta. */
export async function approveEmail(user: CurrentUser, by: string, id: string, preparedAt: string): Promise<{ sent: number; dropped: number; failed: number }> {
  if (!emailSendsOn()) throw new Error("O envio ainda está desligado. Nada foi enviado.");
  const { doc, store } = await openDoc(user, id);
  if (new Date(doc.preparedAt).toISOString() !== preparedAt) throw new Error("O email mudou entretanto. Atualize a página e veja-o outra vez.");
  await assertNotPaused();
  const gql = gqlOf(store);
  if (!(await canTagCustomers(gql))) throw new Error("Falta a permissão write_customers na app da Shopify. Nada foi enviado.");
  const now = new Date();
  const stuck = { status: "sending" as const, startedAt: { $lt: new Date(now.getTime() - STUCK_MS) } };
  if (doc.status === "proposed") {
    const decidedAt = now;
    const r = await EmailApproval.updateOne(
      { _id: doc._id, status: "proposed", preparedAt: doc.preparedAt },
      { $set: { status: "sending", decidedAt, decidedBy: by, startedAt: now, error: "", seal: sealEmail({ ...sealed(doc), decidedAt }) } },
    );
    if (!r.modifiedCount) throw new Error("O email mudou entretanto. Atualize a página e veja-o outra vez.");
  } else {
    const r = await EmailApproval.updateOne({ _id: doc._id, $or: [{ status: "incomplete" }, stuck] }, { $set: { status: "sending", startedAt: now, error: "" } });
    if (!r.modifiedCount) throw new Error("Este envio já está a decorrer.");
  }
  // Só esta passagem pode escrever: se outra a substituiu, ou se alguém parou, acaba aqui.
  const mine = { _id: doc._id, status: "sending" as const, startedAt: now };
  let failed = 0;
  try {
    const d = await EmailApproval.findOne(mine).lean<EmailApprovalDoc>();
    if (!d || !emailSealOk(sealed(d), d.seal)) throw new Error("A aprovação não bate certo com o texto e a lista. Pare este envio e prepare outro.");
    const fresh = new Set((await readAudience(gql, await openCaseEmails(store))).ids);
    const done = new Set(d.sentIds);
    const left = d.customerIds.filter((x) => !done.has(x));
    const ids = left.filter((x) => fresh.has(x));
    await EmailApproval.updateOne(mine, { $set: { dropped: left.length - ids.length } });
    const goOn = async () => {
      await assertNotPaused();
      if (!(await EmailApproval.exists(mine))) throw new Error("O envio foi parado.");
    };
    ({ failed } = await tagApproved(gql, ids, goOn, async (ok) => void (await EmailApproval.updateOne({ _id: doc._id }, { $addToSet: { sentIds: { $each: ok } } }))));
    await EmailApproval.updateOne(
      mine,
      failed
        ? { $set: { status: "incomplete", error: `A Shopify recusou ${failed === 1 ? "1 pessoa" : `${failed} pessoas`}.` } }
        : { $set: { status: "done", open: false, finishedAt: new Date() } },
    );
  } catch (e) {
    await EmailApproval.updateOne(mine, { $set: { status: "incomplete", error: e instanceof Error ? e.message : "Erro inesperado." } });
    throw e;
  }
  const end = await EmailApproval.findById(doc._id).select("sentIds dropped").lean();
  return { sent: end?.sentIds.length ?? 0, dropped: end?.dropped ?? 0, failed };
}

/** Recusar, ou parar um que ficou a meio. Quem já tem a etiqueta já recebeu, ou vai receber. */
export async function closeEmail(user: CurrentUser, by: string, id: string): Promise<EmailApprovalStatus> {
  const { doc } = await openDoc(user, id);
  const status: EmailApprovalStatus = doc.status === "proposed" ? "rejected" : "stopped";
  const now = new Date();
  const r = await EmailApproval.updateOne(
    { _id: doc._id, open: true, status: doc.status },
    { $set: { status, open: false, finishedAt: now, ...(status === "rejected" ? { decidedAt: now, decidedBy: by } : {}) } },
  );
  if (!r.modifiedCount) throw new Error("Este email mudou entretanto. Atualize a página.");
  return status;
}

export type ApprovalView = EmailText & {
  id: string; status: EmailApprovalStatus; people: number; withCase: number; preparedAt: string; preparedBy: string;
  decidedAt: string | null; decidedBy: string; sent: number; dropped: number; error: string; canContinue: boolean;
};
export type StoreApproval = { open: ApprovalView | null; last: ApprovalView | null; start: EmailText };

export async function loadApprovals(stores: readonly { id: string; name: string }[]): Promise<Record<string, StoreApproval>> {
  await connectToDatabase();
  const now = Date.now();
  const view = (d: EmailApprovalDoc | null): ApprovalView | null =>
    d && {
      id: String(d._id), status: d.status, subject: d.subject, text: d.text, textPt: d.textPt, people: d.customerIds.length, withCase: d.withCase,
      preparedAt: new Date(d.preparedAt).toISOString(), preparedBy: d.preparedBy, decidedAt: d.decidedAt ? new Date(d.decidedAt).toISOString() : null, decidedBy: d.decidedBy,
      sent: d.sentIds.length, dropped: d.dropped, error: d.error,
      canContinue: d.status === "incomplete" || (d.status === "sending" && now - new Date(d.startedAt ?? 0).getTime() > STUCK_MS),
    };
  const rows = await Promise.all(
    stores.map(async (s): Promise<[string, StoreApproval]> => {
      const storeId = s.id as unknown as Types.ObjectId;
      const [open, last] = await Promise.all([
        EmailApproval.findOne({ storeId, open: true, status: { $in: OPEN_STATUSES } }).lean<EmailApprovalDoc>(),
        EmailApproval.findOne({ storeId, open: false }).sort({ finishedAt: -1 }).lean<EmailApprovalDoc>(),
      ]);
      return [s.id, { open: view(open), last: view(last), start: open ? { subject: open.subject, text: open.text, textPt: open.textPt } : defaultText(s.name) }];
    }),
  );
  return Object.fromEntries(rows);
}
