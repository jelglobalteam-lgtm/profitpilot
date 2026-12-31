import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { assertNotPaused } from "@/lib/automation-pause";
import { MAX_IMAGE_BYTES, safeImageName, uploadImageToStore } from "@/lib/collection-build/assets";
import { approvableBuild, mainStore } from "@/lib/collection-flow/access";
import { JOB_LOCK_MS, MAX_ATTEMPTS, MAX_CORRECTIONS, afterFailure, creativePrompt, formatOf, requestProblem } from "@/lib/collection-flow/creative-core";
import { imageType } from "@/lib/collection-flow/image-core";
import { acceptedCost } from "@/lib/collection-flow/pieces";
import { AgentJob, type AgentJobDoc } from "@/models/AgentJob";
import { BuildPiece, type BuildPieceDoc } from "@/models/BuildPiece";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";

const isId = (v: string) => /^[a-f0-9]{24}$/i.test(v);
const OPEN = ["em_fila", "a_trabalhar"] as const;
export const CREATIVE_ROUTINE = "criativos";

const stateOf = (p: BuildPieceDoc) => ({ title: p.title || p.key, quote: acceptedCost(p) == null ? "por_aceitar" : "aceite", photos: p.photos.length });

export type CreativeRequest = { buildId: string; pieceIds: string[]; referenceAssetId: string; formats: string[]; count: number; style: string; note: string };

export async function requestCreatives(user: CurrentUser, r: CreativeRequest): Promise<void> {
  const build = await approvableBuild(user, r.buildId);
  if (build.creativesOkAt) throw new Error("Os criativos já estão marcados como OK. Reabra-os para pedir mais.");
  await assertNotPaused(CREATIVE_ROUTINE);
  const pieces = await BuildPiece.find({ buildId: build._id, _id: { $in: r.pieceIds.filter(isId) } }).lean();
  const reference = isId(r.referenceAssetId) ? await CollectionBuildAsset.findOne({ _id: r.referenceAssetId, buildId: build._id, kind: "reference", deletedAt: null }).select("_id").lean() : null;
  const bad = requestProblem({ pieces: pieces.map(stateOf), formats: r.formats, count: r.count, hasReference: Boolean(reference) });
  if (bad) throw new Error(bad);
  // Dois cliques: um pedido por acabar com as mesmas peças não se repete.
  if (await AgentJob.exists({ buildId: build._id, status: { $in: OPEN }, rootAssetId: null, pieceIds: { $size: pieces.length, $all: pieces.map((p) => p._id) } })) throw new Error("Já há um pedido por acabar com estas peças.");
  await AgentJob.create({
    workspaceId: build.workspaceId, buildId: build._id, pieceIds: pieces.map((p) => p._id), referenceAssetId: reference?._id ?? null,
    formats: r.formats, count: r.count, style: r.style.trim().slice(0, 500), note: r.note.trim().slice(0, 1000), requestedBy: user.id, requestedByName: user.name,
  });
}

/** Pede que se corrija uma imagem. Ao fim de 3 correções da mesma imagem, tem de ser uma pessoa. */
export async function requestCorrection(user: CurrentUser, assetId: string, note: string): Promise<void> {
  const a = isId(assetId) ? await CollectionBuildAsset.findOne({ _id: assetId, workspaceId: user.workspaceId, kind: "creative", deletedAt: null }).lean() : null;
  if (!a?.jobId) throw new Error("Só se pedem correções a imagens feitas a partir de um pedido.");
  if (!note.trim()) throw new Error("Escreva o que é preciso mudar.");
  const build = await approvableBuild(user, String(a.buildId));
  if (build.creativesOkAt) throw new Error("Os criativos já estão marcados como OK. Reabra-os para pedir correções.");
  await assertNotPaused(CREATIVE_ROUTINE);
  const root = a.rootAssetId ?? a._id;
  const before = await AgentJob.find({ buildId: build._id, rootAssetId: root, status: { $ne: "cancelado" } }).select("status").lean();
  if (before.some((j) => (OPEN as readonly string[]).includes(j.status))) throw new Error("Já há uma correção desta imagem por acabar.");
  if (before.length >= MAX_CORRECTIONS) throw new Error(`Esta imagem já teve ${MAX_CORRECTIONS} correções. Precisa de uma pessoa.`);
  const origin = await AgentJob.findById(a.jobId).select("pieceIds formats").lean();
  const format = formatOf(a.width, a.height);
  await AgentJob.create({
    workspaceId: build.workspaceId, buildId: build._id, pieceIds: origin?.pieceIds ?? [], referenceAssetId: a._id, rootAssetId: root,
    formats: format ? [format] : (origin?.formats ?? ["1:1"]), count: 1, note: note.trim().slice(0, 1000), requestedBy: user.id, requestedByName: user.name,
  });
}

async function jobOf(user: CurrentUser, jobId: string) {
  const job = isId(jobId) ? await AgentJob.findOne({ _id: jobId, workspaceId: user.workspaceId }).lean() : null;
  if (!job) throw new Error("Pedido não encontrado.");
  return { job, build: await approvableBuild(user, String(job.buildId)) };
}

export async function cancelJob(user: CurrentUser, jobId: string): Promise<void> {
  const { job } = await jobOf(user, jobId);
  await AgentJob.updateOne({ _id: job._id, status: { $in: [...OPEN, "falhou"] } }, { $set: { status: "cancelado", lockedUntil: null, finishedAt: new Date() } });
}

/** Uma pessoa faz o pedido: o agente deixa de lhe pegar. */
export async function takeByHand(user: CurrentUser, jobId: string): Promise<void> {
  const { job } = await jobOf(user, jobId);
  const r = await AgentJob.updateOne({ _id: job._id, status: { $in: ["em_fila", "falhou"] } }, { $set: { status: "a_trabalhar", manual: true, assistant: "", lockedUntil: null, error: "" } });
  if (!r.modifiedCount) throw new Error("O agente já está a tratar deste pedido.");
}

export async function finishByHand(user: CurrentUser, jobId: string): Promise<void> {
  const { job } = await jobOf(user, jobId);
  const r = await AgentJob.updateOne({ _id: job._id, status: "a_trabalhar", manual: true, delivered: { $gt: 0 } }, { $set: { status: "pronto", finishedAt: new Date() } });
  if (!r.modifiedCount) throw new Error("Carregue pelo menos uma imagem antes de terminar.");
}

/** Guarda uma imagem de um pedido. O lugar é reservado antes, para nunca entrarem mais do que as pedidas. */
async function deliver(filter: Record<string, unknown>, job: AgentJobDoc, build: CollectionBuildDoc, file: { bytes: Buffer; name: string }): Promise<string> {
  if (file.bytes.length > MAX_IMAGE_BYTES) throw new Error("A imagem tem mais de 1 MB.");
  const type = imageType(file.bytes);
  if (type !== "image/jpeg" && type !== "image/png") throw new Error("Só imagens JPG ou PNG.");
  const { default: sharp } = await import("sharp");
  const size = await sharp(file.bytes).metadata().catch(() => null);
  const format = size?.width && size.height ? formatOf(size.width, size.height) : null;
  if (!format || !job.formats.includes(format)) throw new Error(`A imagem tem ${size?.width ?? "?"}×${size?.height ?? "?"}. O pedido é ${job.formats.join(", ")}.`);
  if (build.creativesOkAt) throw new Error("Os criativos já estão marcados como OK.");
  const slot = await AgentJob.findOneAndUpdate({ ...filter, _id: job._id, status: "a_trabalhar", delivered: { $lt: job.count } }, { $inc: { delivered: 1 } }, { returnDocument: "after" }).lean();
  if (!slot) throw new Error("Este pedido já tem as imagens todas ou já não está aberto.");
  try {
    const name = safeImageName(`${build.tag}-ia-${String(job._id).slice(-6)}-${slot.delivered}.${type === "image/png" ? "png" : "jpg"}`, `${build.tag}-ia`);
    const up = await uploadImageToStore((await mainStore(build)) as never, { bytes: file.bytes, filename: name, contentType: type });
    const position = await CollectionBuildAsset.countDocuments({ buildId: build._id, kind: "creative" });
    const [root, reference] = [job.rootAssetId, job.referenceAssetId ? await CollectionBuildAsset.findById(job.referenceAssetId).select("tags").lean() : null];
    const asset = await CollectionBuildAsset.create({
      workspaceId: build.workspaceId, buildId: build._id, kind: "creative", jobId: job._id, rootAssetId: root, check: "por_conferir", tags: reference?.tags ?? build.flowTags ?? [],
      originalName: name, contentType: type, size: file.bytes.length, fileId: up.fileId, url: up.url, width: size!.width, height: size!.height, position,
    });
    return String(asset._id);
  } catch (e) {
    await AgentJob.updateOne({ _id: job._id, delivered: { $gt: 0 } }, { $inc: { delivered: -1 } });
    throw e;
  }
}

export async function deliverByHand(user: CurrentUser, jobId: string, file: { bytes: Buffer; name: string }): Promise<void> {
  const { job, build } = await jobOf(user, jobId);
  await deliver({ manual: true }, job, build, file);
}

/** O texto do pedido e as imagens que têm de ir com ele. */
export async function jobBrief(job: AgentJobDoc) {
  const pieces = await BuildPiece.find({ _id: { $in: job.pieceIds } }).lean();
  const reference = job.referenceAssetId ? await CollectionBuildAsset.findById(job.referenceAssetId).select("url").lean() : null;
  return {
    prompt: creativePrompt({
      pieces: pieces.map((p) => ({ title: p.title, photos: p.photos.length })), style: job.style ?? "", note: job.note ?? "", formats: job.formats, count: job.count,
      hasReference: Boolean(reference), correction: Boolean(job.rootAssetId),
    }),
    photos: pieces.map((p) => ({ piece: p.title, urls: p.photos.map((f) => f.url).filter((u): u is string => !!u) })),
    reference: reference?.url || null,
  };
}

/* ---------- Agente ligado por chave ---------- */

type AgentRef = { keyId: mongoose.Types.ObjectId; assistant: string; workspaceId: mongoose.Types.ObjectId };

/** Fica com o pedido mais antigo. Um que outro agente tenha largado a meio volta a contar como tentativa. */
export async function claimJob(agent: AgentRef, now = new Date()) {
  const stale = { status: "a_trabalhar" as const, manual: false, lockedUntil: { $lt: now } };
  await AgentJob.updateMany({ workspaceId: agent.workspaceId, ...stale, attempts: { $gte: MAX_ATTEMPTS } }, { $set: { status: "falhou", error: "O agente parou a meio 3 vezes.", lockedUntil: null, finishedAt: now } });
  const job = await AgentJob.findOneAndUpdate(
    { workspaceId: agent.workspaceId, attempts: { $lt: MAX_ATTEMPTS }, $or: [{ status: "em_fila" }, stale] },
    { $set: { status: "a_trabalhar", manual: false, keyId: agent.keyId, assistant: agent.assistant, lockedUntil: new Date(now.getTime() + JOB_LOCK_MS), error: "" }, $inc: { attempts: 1 } },
    { sort: { createdAt: 1 }, returnDocument: "after" },
  ).lean();
  if (!job) return null;
  return { job_id: String(job._id), images: job.count, already_delivered: job.delivered, formats: job.formats, attempt: job.attempts, ...(await jobBrief(job)) };
}

const mine = (agent: AgentRef) => ({ workspaceId: agent.workspaceId, keyId: agent.keyId, manual: false, status: "a_trabalhar" as const });

export async function agentDeliver(agent: AgentRef, jobId: string, file: { bytes: Buffer; name: string }): Promise<{ id: string }> {
  const job = isId(jobId) ? await AgentJob.findOne({ ...mine(agent), _id: jobId }).lean() : null;
  if (!job) throw new Error("Este pedido não é seu ou já não está aberto.");
  const build = await CollectionBuild.findOne({ _id: job.buildId, approvalFlow: true, deletedAt: null }).lean();
  if (!build) throw new Error("A coleção já não existe.");
  const id = await deliver(mine(agent), job, build, file);
  await AgentJob.updateOne({ _id: job._id, ...mine(agent) }, { $set: { lockedUntil: new Date(Date.now() + JOB_LOCK_MS) } });
  return { id };
}

export async function agentFinish(agent: AgentRef, jobId: string, error: string): Promise<{ status: string }> {
  const job = isId(jobId) ? await AgentJob.findOne({ ...mine(agent), _id: jobId }).lean() : null;
  if (!job) throw new Error("Este pedido não é seu ou já não está aberto.");
  if (!error && !job.delivered) throw new Error("Entregue pelo menos uma imagem, ou diga o que falhou.");
  const status = error ? afterFailure(job.attempts) : "pronto";
  await AgentJob.updateOne({ ...mine(agent), _id: job._id }, { $set: { status, error: error.slice(0, 500), lockedUntil: null, finishedAt: status === "em_fila" ? null : new Date() } });
  return { status };
}
