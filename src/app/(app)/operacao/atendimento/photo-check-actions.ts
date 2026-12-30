"use server";

import { redirect } from "next/navigation";
import { revalidatePath } from "next/cache";
import mongoose from "mongoose";
import { z } from "zod";
import { getCurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { compareCase, disputeImages, loadComparison } from "@/lib/photo-check";
import { PHOTO_VERDICTS, VERDICT_LABEL, keepWrong, messageContradicts, newReplyNote, orderOfPart, type PhotoCheck } from "@/lib/photo-check-core";
import { wrongItemDispute } from "@/lib/primeflow";
import { MAX_DISPUTE_PHOTOS } from "@/lib/primeflow/dispute-photo";
import { photoToJpeg } from "@/lib/mail/photos";
import { roleRank } from "@/lib/rbac";
import { CsCase } from "@/models/CsCase";
import { CsEvent } from "@/models/CsEvent";
import { decideCsCaseAction } from "./actions";

async function editor() {
  const user = await getCurrentUser();
  if (!user?.workspaceId) redirect("/login");
  return roleRank(user.role) >= roleRank("editor") ? user : null;
}
type Editor = NonNullable<Awaited<ReturnType<typeof editor>>>;
const who = (u: Editor) => (u.role === "owner" ? "pelo Emanuel" : `por ${u.name || "alguém da equipa"}`);

/** Junta uma linha à cronologia, com o número a seguir ao último. */
async function note(caseId: mongoose.Types.ObjectId, wid: mongoose.Types.ObjectId, set: Record<string, unknown>, summary: string) {
  const c = await CsCase.findOne({ _id: caseId, workspaceId: wid }, { timeline: 1 }).lean<{ timeline?: unknown[] }>();
  await CsCase.updateOne({ _id: caseId, workspaceId: wid }, { $set: set, $push: { timeline: { at: new Date(), n: (c?.timeline?.length ?? 0) + 1, summary } } });
}

const verdictSchema = z.object({
  caseId: z.string().min(1),
  photoCount: z.number().int().min(0).max(1000),
  items: z.array(z.object({ key: z.string().max(400), title: z.string().max(300), verdict: z.enum(PHOTO_VERDICTS) })).min(1).max(60),
});

/** Guarda a resposta à comparação. Não envia nada nem abre disputas. */
export async function savePhotoCheckAction(input: z.infer<typeof verdictSchema>): Promise<{ error?: string; at?: string; photoCheck?: PhotoCheck }> {
  const user = await editor();
  if (!user) return { error: "Sem permissão." };
  const p = verdictSchema.safeParse(input);
  if (!p.success) return { error: "Dados inválidos." };
  const c = await compareCase(p.data.caseId, user.workspaceId);
  if (!c) return { error: "Caso não encontrado." };
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const by = new mongoose.Types.ObjectId(user.id);
  const text = p.data.items.map((i) => `${i.title}: ${VERDICT_LABEL[i.verdict]}`).join("; ");
  const at = new Date();
  const items = keepWrong(c.photoCheck?.items ?? [], p.data.items);
  await note(c._id, wid, { photoCheck: { at, by, photoCount: p.data.photoCount, items } }, `Fotografias do cliente comparadas com as do site ${who(user)}. ${text}.`);
  await CsEvent.create({ workspaceId: wid, caseId: c._id, type: "fotografias", note: text, actorId: by });
  // Sem revalidatePath: relia a página inteira antes de fechar a janela. O ecrã mostra logo a resposta.
  return { at: at.toISOString(), photoCheck: { at: at.toISOString(), photoCount: p.data.photoCount, items } };
}

const disputeSchema = z.object({
  caseId: z.string().min(1),
  parts: z.array(z.string().regex(/^#?\d+-[A-Za-z]/)).min(1).max(20),
  solution: z.enum(["reembolso", "reenviar"]),
  message: z.string().min(10).max(3000),
  /** Artigos cuja imagem do site vai à frente. */
  siteKeys: z.array(z.string().max(400)).max(MAX_DISPUTE_PHOTOS),
  photoIds: z.array(z.string().regex(/^[0-9a-f]{24}$|^[0-9a-f]{40}$/)).min(1).max(MAX_DISPUTE_PHOTOS),
  /** Rejeita a proposta por aprovar e pede à rotina outra. */
  newReply: z.boolean(),
});
export type DisputeRequest = z.infer<typeof disputeSchema>;
export type DisputePreview = { parts: { number: string; item: string }[]; message: string; image: string; notes: string[]; past: string };

async function prepare(input: DisputeRequest, user: Editor) {
  const p = disputeSchema.safeParse(input);
  if (!p.success) return { error: "Dados inválidos." } as const;
  const d = p.data;
  if (d.siteKeys.length + d.photoIds.length > MAX_DISPUTE_PHOTOS) return { error: `Cabem ${MAX_DISPUTE_PHOTOS} fotografias, a contar com as do nosso site.` } as const;
  if (messageContradicts(d.message, d.solution)) {
    return { error: d.solution === "reenviar" ? "O texto pede um reembolso, mas escolheu reenvio. Acerte o texto ou a escolha." : "O texto pede um reenvio, mas escolheu reembolso. Acerte o texto ou a escolha." } as const;
  }
  const orders = [...new Set(d.parts.map(orderOfPart))];
  if (orders.length !== 1) return { error: "Uma disputa é só de uma encomenda. Abra uma para cada." } as const;
  const c = await compareCase(d.caseId, user.workspaceId);
  if (!c) return { error: "Caso não encontrado." } as const;
  const cmp = await loadComparison(c);
  const orderId = cmp.orderIds[orders[0]];
  if (!orderId) return { error: `A encomenda ${orders[0]} não é deste caso.` } as const;
  const site = d.siteKeys.map((k) => cmp.items.find((i) => i.key === k)?.images[0]);
  if (site.some((u) => !u)) return { error: "Um dos artigos já não tem imagem no site. Feche e volte a abrir a comparação." } as const;
  const run = (confirm: boolean) =>
    wrongItemDispute(orderId, { parts: d.parts, solution: d.solution, message: d.message, photos: d.photoIds.length }, { confirm, loadPhotos: () => disputeImages(c, site as string[], d.photoIds) });
  return { d, c, run } as const;
}

const reason = (e: unknown) => (e instanceof Error ? e.message : "Não foi possível falar com a PrimeFlow.");

/** O que a Mia vai receber, tal como vai. Não abre nada. */
export async function previewDisputeAction(input: DisputeRequest): Promise<{ error: string } | { error?: undefined; preview: DisputePreview }> {
  const user = await editor();
  if (!user) return { error: "Sem permissão." };
  try {
    const x = await prepare(input, user);
    if ("error" in x) return { error: x.error ?? "Dados inválidos." };
    const r = await x.run(false);
    if (r.error !== null) return { error: r.error };
    const small = r.image ? await photoToJpeg(r.image, { type: "image/jpeg", maxPx: 1400 }) : null;
    return {
      preview: {
        parts: r.parts.map((p) => ({ number: p.number, item: p.item })),
        message: r.message,
        image: small ? `data:image/jpeg;base64,${small.data.toString("base64")}` : "",
        notes: r.notes,
        past: r.past,
      },
    };
  } catch (e) {
    return { error: reason(e) };
  }
}

/** Enquanto dura, um segundo pedido para o mesmo caso é recusado. */
const LOCK_MS = 10 * 60_000;

/** Abre a disputa. Chega logo à Mia e não se cancela pela app: só o proprietário, depois de ver a pré-visualização. */
export async function openDisputeAction(input: DisputeRequest): Promise<{ error?: string; warning?: string }> {
  const user = await editor();
  if (!user) return { error: "Sem permissão." };
  if (user.role !== "owner") return { error: "Só o Emanuel (proprietário) pode abrir uma disputa." };
  let x: Awaited<ReturnType<typeof prepare>>;
  try {
    x = await prepare(input, user);
  } catch (e) {
    return { error: `${reason(e)} Nada foi aberto.` };
  }
  if ("error" in x) return { error: x.error };
  const { d, c, run } = x;
  await connectToDatabase();
  const wid = new mongoose.Types.ObjectId(user.workspaceId);
  const now = new Date();
  const locked = await CsCase.updateOne(
    { _id: c._id, workspaceId: wid, $or: [{ disputeLockAt: null }, { disputeLockAt: { $lt: new Date(now.getTime() - LOCK_MS) } }] },
    { $set: { disputeLockAt: now } },
  );
  if (!locked.modifiedCount) return { error: "Já se está a abrir uma disputa deste caso, ou a última tentativa ficou por confirmar. Veja no site da PrimeFlow antes de repetir." };
  const unlock = () => CsCase.updateOne({ _id: c._id, workspaceId: wid }, { $set: { disputeLockAt: null } }).catch(() => undefined);

  let r: Awaited<ReturnType<typeof run>>;
  try {
    r = await run(true);
  } catch (e) {
    await unlock();
    return { error: `${reason(e)} Nada foi aberto.` };
  }
  if (r.error !== null) {
    if (r.uncertain) return { error: `${r.error} Veja no site da PrimeFlow se já lá está antes de repetir.` };
    await unlock();
    return { error: r.error };
  }

  // A disputa já está na PrimeFlow: daqui para a frente, uma falha é só um aviso.
  const numbers = r.parts.map((p) => p.number);
  const warnings = r.seen ? [] : ["A disputa seguiu, mas ainda não aparece na lista da PrimeFlow. Confirme lá e não volte a abrir."];
  try {
    const by = new mongoose.Types.ObjectId(user.id);
    const what = `Disputa aberta na PrimeFlow ${who(user)}, na app: ${numbers.join(", ")}, artigo errado, a pedir ${d.solution === "reenviar" ? "o reenvio" : "o reembolso"}.`;
    await note(c._id, wid, { ...(r.seen ? { disputeLockAt: null } : {}), pfDispute: { status: "aberta", openedAt: now, solution: d.solution, lastCheckedAt: null, supplierReply: "", inOurInterest: null } }, `${what} Texto enviado: ${r.message}`);
    await CsEvent.create({ workspaceId: wid, caseId: c._id, type: "disputa:aberta", note: what, actorId: by });
    const fresh = await CsCase.findOne({ _id: c._id, workspaceId: wid }, { decision: 1, status: 1 }).lean<{ decision?: string | null; status: string }>();
    if (d.newReply && fresh && !fresh.decision && ["para_aprovar", "escalar", "reembolso"].includes(fresh.status)) {
      const rejected = await decideCsCaseAction({ caseId: String(c._id), decision: "rejeitado", note: newReplyNote(numbers, d.solution) });
      if (rejected.error) warnings.push(`A disputa está aberta, mas não foi possível pedir o texto novo para o cliente: ${rejected.error}`);
    }
  } catch (e) {
    console.error("[disputa aberta na app, por registar no caso]", e);
    warnings.push(`A disputa de ${numbers.join(", ")} está aberta, mas não ficou registada no caso. Não volte a abrir.`);
  }
  revalidatePath("/operacao/atendimento");
  return warnings.length ? { warning: warnings.join(" ") } : {};
}
