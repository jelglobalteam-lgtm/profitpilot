import "server-only";
import { randomBytes } from "node:crypto";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { assertNotPaused } from "@/lib/automation-pause";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { approvableBuild } from "@/lib/collection-flow/access";
import { LINK_DAYS, WARN_HOURS, cleanTexts, needsWarning, packageMessage, packageProblems, withLink } from "@/lib/collection-flow/agency-core";
import { hashToken, packageLink, sealOf } from "@/lib/collection-flow/agency-link";
import { pageOpened } from "@/lib/collection-flow/publish-core";
import { encrypt } from "@/lib/crypto";
import { nextTaskNumber } from "@/lib/operation-tasks";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { cancelPackageMessage, queuePackageMessage } from "@/lib/whatsapp-outbox";
import { AgencyPackage, type AgencyPackageDoc } from "@/models/AgencyPackage";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { OperationTask } from "@/models/OperationTask";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

export const SEND_ROUTINE = "agencia_envio";

export type SendInput = { buildId: string; countries: string[]; headlines: string[]; descriptions: string[] };

/** O sim da Laura: fecha o conteúdo, cria a ligação e põe a mensagem na fila do grupo. */
export async function sendPackage(user: CurrentUser, i: SendInput): Promise<void> {
  const build = await approvableBuild(user, i.buildId);
  const url = build.publication?.pageUrl ?? "";
  if (!build.publishedAt || build.publication?.status !== "publicada" || !url) throw new Error("Publique primeiro a coleção.");
  if (!build.creativesOkAt) throw new Error("Marque primeiro os criativos como OK.");
  await assertNotPaused(SEND_ROUTINE);
  const assets = await CollectionBuildAsset.find({ buildId: build._id, kind: "creative", state: "chosen", deletedAt: null }).sort({ position: 1, createdAt: 1 }).limit(MAX_CHOSEN + 1).lean();
  if (assets.some((a) => !a.url)) throw new Error("Há imagens ainda a ser processadas. Tente outra vez daqui a um minuto.");
  const images = assets.map((a, n) => ({ name: `${build.tag}-${String(n + 1).padStart(2, "0")}.${a.contentType === "image/png" ? "png" : "jpg"}`, url: a.url, width: a.width, height: a.height, contentType: a.contentType }));
  const content = { title: build.title, url, countries: [...new Set(i.countries)], ...cleanTexts(i.headlines, i.descriptions) };
  const bad = packageProblems({ ...content, images: images.map((x, n) => ({ ...x, id: String(n) })) });
  if (bad.length) throw new Error(bad[0]);
  const res = await fetch(url, { cache: "no-store", signal: AbortSignal.timeout(15_000) }).catch(() => null);
  if (!res || !pageOpened(res.status, res.url)) throw new Error("A página da coleção não está a abrir. Confirme na loja antes de enviar.");

  const token = randomBytes(32).toString("base64url");
  const now = new Date();
  const doc = {
    _id: new mongoose.Types.ObjectId(), workspaceId: build.workspaceId, buildId: build._id, storeId: build.storeId, ...content, images,
    tokenHash: hashToken(token), tokenEncrypted: encrypt(token), expiresAt: new Date(now.getTime() + LINK_DAYS * 86_400_000), active: true,
    approvedAt: now, approvedBy: new mongoose.Types.ObjectId(user.id), approvedByName: user.name,
  };
  const seal = sealOf(doc as unknown as AgencyPackageDoc);
  try {
    // Dois cliques: só cabe um pacote ativo por coleção.
    await AgencyPackage.create({ ...doc, seal });
  } catch (e) {
    if ((e as { code?: number }).code === 11000) throw new Error("Este pacote já foi enviado. Para mandar outro, anule primeiro a ligação.");
    throw e;
  }
  const text = packageMessage(content);
  const sent = await queuePackageMessage({ workspaceId: build.workspaceId, packageId: String(doc._id), text, realText: withLink(text, packageLink(doc)), userId: user.id }).catch((e) => ({ ok: false as const, error: e instanceof Error ? e.message : "A mensagem não entrou na fila." }));
  if (!sent.ok) {
    await AgencyPackage.updateOne({ _id: doc._id }, { $set: { active: false } });
    throw new Error(sent.error);
  }
  await AgencyPackage.updateOne({ _id: doc._id }, { $set: { outboxId: sent.id } });
}

/** A ligação deixa de abrir e, se a mensagem ainda não saiu, não sai. */
export async function revokePackage(user: CurrentUser, buildId: string): Promise<void> {
  const build = await approvableBuild(user, buildId);
  const p = await AgencyPackage.findOneAndUpdate({ buildId: build._id, active: true }, { $set: { active: false } }).lean();
  if (!p) throw new Error("Não há nenhuma ligação ativa.");
  await cancelPackageMessage(build.workspaceId, String(p._id), user.id);
  await closeWarning(p);
}

const warningRef = (p: Pick<AgencyPackageDoc, "_id">) => `agencia:${String(p._id)}`;
const closeWarning = (p: Pick<AgencyPackageDoc, "_id" | "workspaceId">) => OperationTask.updateMany({ workspaceId: p.workspaceId, ref: warningRef(p), deletedAt: null, status: { $ne: "done" } }, { $set: { status: "done" } });

/** Sem «Received» 24 horas depois de a mensagem sair, abre uma tarefa a quem a enviou. Nunca volta a enviar. */
export async function warnUnreceived(workspaceId: mongoose.Types.ObjectId, now: Date): Promise<number> {
  const rows = await AgencyPackage.find({ workspaceId, active: true, approvedAt: { $gt: new Date(now.getTime() - LINK_DAYS * 86_400_000) } }).lean();
  const sent = new Map((await WhatsAppOutbox.find({ _id: { $in: rows.flatMap((p) => (p.outboxId ? [p.outboxId] : [])) } }).select("sentAt").lean()).map((o) => [String(o._id), o.sentAt ?? null]));
  let n = 0;
  for (const p of rows) {
    if (p.receivedAt) {
      if (p.warnedAt) await closeWarning(p);
      continue;
    }
    if (!needsWarning({ active: p.active, receivedAt: p.receivedAt ?? null, warnedAt: p.warnedAt ?? null }, sent.get(String(p.outboxId)) ?? null, now)) continue;
    const claimed = await AgencyPackage.updateOne({ _id: p._id, warnedAt: null, receivedAt: null }, { $set: { warnedAt: now } });
    if (!claimed.modifiedCount) continue;
    const last = await OperationTask.findOne({ workspaceId, status: "todo", storeId: p.storeId, deletedAt: null }).sort({ position: -1 }).select("position").lean();
    await OperationTask.create({
      workspaceId, storeId: p.storeId, title: `A agência ainda não confirmou: ${p.title}`.slice(0, 200),
      description: `A mensagem saiu há mais de ${WARN_HOURS} horas e ninguém carregou em «Received».\n${appPublicBaseUrl() ?? ""}/operacao/montagem/${String(p.buildId)}\nA app não volta a enviar sozinha.`,
      status: "todo", number: await nextTaskNumber(workspaceId), position: (last?.position ?? 0) + 1, assigneeId: p.approvedBy, source: "montagem", ref: warningRef(p),
    });
    n++;
  }
  return n;
}
