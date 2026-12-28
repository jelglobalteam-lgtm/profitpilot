"use server";

import { Types } from "mongoose";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { googleWritesOn } from "@/lib/agency/google";
import { COUNTRIES, DELIVERY, deliveryProblems, earliestPublish, logoAllowed } from "@/lib/agency/launch-core";
import { RULES } from "@/lib/agency/rules-core";
import { AGENCY_ROUTINE, deliveryImages, evaluateStore, executeApproved, storeHosts } from "@/lib/agency/run";
import { decisionSeal, deliverySeal, settingsSeal } from "@/lib/agency/seal";
import { AGENCY_MODES, AGENCY_STATES, MODE_INFO, STATE_INFO, modeWrites, stateNeedsOwner } from "@/lib/agency/states";
import { assertNotPaused } from "@/lib/automation-pause";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { requireStoreForUser } from "@/lib/store-scope";
import { canAccessStore } from "@/lib/store-access";
import { dateKeyInTimezone } from "@/lib/store-timezone";
import { AgencyDecision, type AgencyDecisionDoc } from "@/models/AgencyDecision";
import { AgencyDelivery, type AgencyDeliveryDoc } from "@/models/AgencyDelivery";
import { AgencyStore, type AgencyStoreDoc } from "@/models/AgencyStore";
import { CollectionBuild } from "@/models/CollectionBuild";

export type ActionResult = { ok: true; message?: string; warn?: boolean } | { ok: false; error: string };

const OWNER_ONLY = "Só o proprietário pode fazer isto.";
const id = z.string().regex(/^[a-f0-9]{24}$/i, "Pedido inválido.");

async function act(role: "editor" | "owner", run: (user: CurrentUser) => Promise<string | { warn: string } | void>): Promise<ActionResult> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    if (roleRank(user.role) < roleRank("editor")) throw new Error("Sem permissão.");
    if (role === "owner" && user.role !== "owner") throw new Error(OWNER_ONLY);
    await connectToDatabase();
    const message = await run(user);
    return typeof message === "object" ? { ok: true, message: message.warn, warn: true } : { ok: true, message: message ?? undefined };
  } catch (e) {
    if (e instanceof z.ZodError) return { ok: false, error: e.issues[0]?.message ?? "Dados inválidos." };
    return { ok: false, error: e instanceof Error ? e.message : "Erro inesperado." };
  } finally {
    // Também com erro: uma aprovação pode ter feito umas mudanças e falhado outras.
    revalidatePath("/agencia", "layout");
  }
}

const who = (u: CurrentUser) => u.name || u.username || "Utilizador";

/** Registo da loja na Agência; cria-o desligado na primeira vez. */
async function agencyStore(user: CurrentUser, storeId: string): Promise<AgencyStoreDoc> {
  await requireStoreForUser(user, id.parse(storeId), "_id");
  const key = { storeId: new Types.ObjectId(storeId) };
  await AgencyStore.updateOne(key, { $setOnInsert: { ...key, workspaceId: new Types.ObjectId(user.workspaceId) } }, { upsert: true });
  return (await AgencyStore.findOne(key).lean<AgencyStoreDoc>())!;
}

/** Grava e volta a selar. Se alguém gravou entretanto, recusa, para não selar o que não se viu. */
async function saveStore(before: AgencyStoreDoc, set: Partial<AgencyStoreDoc>, user: CurrentUser, text: string, note = "") {
  const r = await AgencyStore.updateOne(
    { _id: before._id, mode: before.mode, state: before.state, breakeven: before.breakeven ?? null, startBudget: before.startBudget, campaignCap: before.campaignCap ?? null, storeCap: before.storeCap ?? null },
    { $set: { ...set, settingsSeal: settingsSeal({ ...before, ...set }) }, $push: { history: { $each: [{ at: new Date(), by: who(user), text, note }], $slice: -100 } } },
  );
  if (!r.matchedCount) throw new Error("As definições mudaram entretanto. Atualize a página e tente de novo.");
}

export async function setStateAction(storeId: string, state: string, note: string): Promise<ActionResult> {
  return act("editor", async (user) => {
    const next = z.enum(AGENCY_STATES, "Estado inválido.").parse(state);
    const s = await agencyStore(user, storeId);
    if (s.state === next) return;
    if (s.suspended) throw new Error("A conta Google está suspensa: o estado fica fechado até ela voltar.");
    if (user.role !== "owner" && stateNeedsOwner(s.state, next)) throw new Error(`Só o proprietário pode passar a loja a ${STATE_INFO[next].label}.`);
    const text = note.trim().slice(0, 300);
    await saveStore(s, { state: next, stateSince: new Date(), stateBy: who(user), stateNote: text }, user, `Estado: ${STATE_INFO[s.state].label} → ${STATE_INFO[next].label}`, text);
    if (s.mode === "off") return `Estado guardado: ${STATE_INFO[next].label}.`;
    // O estado novo muda as decisões do dia: recalcula já, para um «Pause» não esperar pela manhã.
    const started = new Date();
    try {
      await assertNotPaused(AGENCY_ROUTINE);
      await evaluateStore(s.storeId);
      const left = await AgencyDecision.find({ storeId: s.storeId, status: { $in: ["proposed", "failed", "unconfirmed"] }, updatedAt: { $gte: started } }).select("status").lean();
      const bad = left.filter((d) => d.status !== "proposed").length;
      const count = (n: number) => (n === 1 ? "1 mudança" : `${n} mudanças`);
      if (bad) return { warn: `Estado guardado, mas ${count(bad)} ${bad === 1 ? "não ficou confirmada" : "não ficaram confirmadas"} no Google. Veja em Decisões.` };
      if (left.length) return { warn: `Estado guardado. No Google ainda não mudou nada: ${count(left.length)} à espera do sim do proprietário, em Decisões.` };
      return `Estado guardado: ${STATE_INFO[next].label}.`;
    } catch (e) {
      return { warn: `Estado guardado, mas as campanhas ainda não foram vistas: ${e instanceof Error ? e.message : "erro"}` };
    }
  });
}

const money = z.number("Escreva um número.").finite().min(RULES.minDailyBudget, `O mínimo por dia é ${RULES.minDailyBudget}.`).max(100_000, "Valor demasiado alto.");
const rulesSchema = z.object({
  mode: z.enum(AGENCY_MODES, "Modo inválido."),
  breakeven: z.number().finite().min(1, "O ROAS mínimo tem de ser 1 ou mais.").max(20, "ROAS mínimo demasiado alto.").nullable(),
  startBudget: money,
  campaignCap: money.nullable(),
  storeCap: money.nullable(),
});

/** Modo, ROAS mínimo e tetos: decidem quanto se pode gastar, por isso são do proprietário. */
export async function saveRulesAction(storeId: string, input: z.infer<typeof rulesSchema>): Promise<ActionResult> {
  return act("owner", async (user) => {
    const v = rulesSchema.parse(input);
    if (v.mode !== "off" && !v.breakeven) throw new Error("Defina primeiro o ROAS mínimo.");
    if (modeWrites(v.mode) && (v.campaignCap === null || v.storeCap === null)) throw new Error(`Para usar «${MODE_INFO[v.mode].label}» defina os dois tetos diários.`);
    if (v.campaignCap !== null && v.startBudget > v.campaignCap) throw new Error("O orçamento inicial passa o teto por campanha.");
    if (v.campaignCap !== null && v.storeCap !== null && v.campaignCap > v.storeCap) throw new Error("O teto por campanha passa o teto da loja.");
    const s = await agencyStore(user, storeId);
    const cap = (n: number | null | undefined) => n ?? "sem teto";
    const pt = (n: number) => String(n).replace(".", ",");
    await saveStore(s, v, user, `Modo ${MODE_INFO[v.mode].label}; ROAS mínimo ${v.breakeven === null ? "por definir" : pt(v.breakeven)}; início ${pt(v.startBudget)}; tetos ${cap(v.campaignCap)} e ${cap(v.storeCap)}`);
    // As propostas em aberto foram feitas com as regras antigas.
    await AgencyDecision.updateMany({ storeId: s.storeId, status: "proposed" }, { $set: { status: "expired", finishedAt: new Date() } });
    return "Definições guardadas.";
  });
}

const profileSchema = z.object({
  businessName: z.string().trim().max(DELIVERY.businessName, `O nome da marca tem no máximo ${DELIVERY.businessName} caracteres.`),
  logoUrl: z.string().trim().max(500),
  countries: z.array(z.enum(Object.keys(COUNTRIES) as [string, ...string[]], "País inválido.")).max(10),
});
export async function saveProfileAction(storeId: string, input: z.infer<typeof profileSchema>): Promise<ActionResult> {
  return act("editor", async (user) => {
    const v = profileSchema.parse(input);
    const s = await agencyStore(user, storeId);
    if (v.logoUrl && !logoAllowed(v.logoUrl, await storeHosts(s.storeId))) throw new Error("O logótipo tem de ser um endereço https dos Ficheiros da loja (cdn.shopify.com).");
    await AgencyStore.updateOne({ _id: s._id }, { $set: v });
    return "Dados dos anúncios guardados.";
  });
}

const competitorSchema = z.array(z.object({ name: z.string().trim().min(1, "Falta o nome do concorrente.").max(80), url: z.url({ protocol: /^https?$/, error: "O site tem de começar por https://." }).max(300) })).max(10, "No máximo 10 concorrentes por loja.");
export async function saveCompetitorsAction(storeId: string, list: { name: string; url: string }[]): Promise<ActionResult> {
  return act("editor", async (user) => {
    const competitors = competitorSchema.parse(list);
    const s = await agencyStore(user, storeId);
    await AgencyStore.updateOne({ _id: s._id }, { $set: { competitors } });
    return "Concorrentes guardados.";
  });
}

/** Marca à mão a suspensão e o passo em que vai. A leitura do Google também a marca, mas só o proprietário a tira. */
export async function setSuspensionAction(storeId: string, suspended: boolean, step: number): Promise<ActionResult> {
  return act("editor", async (user) => {
    const s = await agencyStore(user, storeId);
    if (s.suspended && !suspended && user.role !== "owner") throw new Error("Só o proprietário pode dizer que a conta voltou.");
    await AgencyStore.updateOne(
      { _id: s._id },
      {
        $set: { suspended: Boolean(suspended), suspendedStep: suspended ? z.number().int().min(0).max(3).parse(step) : 0 },
        ...(s.suspended !== suspended ? { $push: { history: { $each: [{ at: new Date(), by: who(user), text: suspended ? "Conta Google suspensa" : "Conta Google de volta", note: "" }], $slice: -100 } } } : {}),
      },
    );
  });
}

export async function evaluateNowAction(storeId: string): Promise<ActionResult> {
  return act("owner", async (user) => {
    const s = await agencyStore(user, storeId);
    if (s.mode === "off") throw new Error("A loja está desligada na Agência.");
    const r = await evaluateStore(s.storeId);
    return r.decisions ? `${r.decisions === 1 ? "Uma mudança" : `${r.decisions} mudanças`} para hoje.` : "Nada a mudar hoje.";
  });
}

async function openDecisions(user: CurrentUser, ids: string[]) {
  const list = await AgencyDecision.find({ _id: { $in: z.array(id).min(1).max(100).parse(ids) }, workspaceId: user.workspaceId, status: "proposed" }).lean<AgencyDecisionDoc[]>();
  if (!list.length || list.some((d) => !canAccessStore(user.storeAccess, String(d.storeId)))) throw new Error("Já não há nada por responder aqui. Atualize a página.");
  return list;
}

export async function approveDecisionsAction(ids: string[]): Promise<ActionResult> {
  return act("owner", async (user) => {
    if (!googleWritesOn()) throw new Error("As alterações no Google estão desligadas na app.");
    await assertNotPaused(AGENCY_ROUTINE);
    const list = await openDecisions(user, ids);
    const approved: AgencyDecisionDoc[] = [];
    for (const d of list) {
      const decidedAt = new Date();
      const seal = decisionSeal({ ...d, decidedAt });
      // O filtro repete os valores vistos: aprova-se o que estava no ecrã e nada mais.
      const r = await AgencyDecision.updateOne({ _id: d._id, status: "proposed", before: d.before ?? null, after: d.after ?? null, dateKey: d.dateKey }, { $set: { status: "approved", decidedAt, decidedBy: who(user), seal } });
      if (r.modifiedCount) approved.push(d);
    }
    for (const storeId of new Set(approved.map((d) => String(d.storeId)))) await executeApproved(new Types.ObjectId(storeId), approved.filter((d) => String(d.storeId) === storeId).map((d) => d._id));
    const after = await AgencyDecision.find({ _id: { $in: approved.map((d) => d._id) } }).select("status error campaignName").lean();
    const bad = after.filter((d) => d.status !== "done");
    if (bad.length) throw new Error(`${after.length - bad.length} de ${after.length} feitas. ${bad[0].campaignName}: ${bad[0].error || "ficou por fazer."}`);
    return after.length === 1 ? "Feito e confirmado no Google." : `${after.length} mudanças feitas e confirmadas no Google.`;
  });
}

export async function rejectDecisionsAction(ids: string[]): Promise<ActionResult> {
  return act("owner", async (user) => {
    const list = await openDecisions(user, ids);
    await AgencyDecision.updateMany({ _id: { $in: list.map((d) => d._id) }, status: "proposed" }, { $set: { status: "rejected", decidedAt: new Date(), decidedBy: who(user) } });
    return "Recusado. As campanhas ficam como estão.";
  });
}

const lines = (max: number, limit: number) => z.array(z.string().trim().max(limit, `Cada linha tem no máximo ${limit} caracteres.`)).max(max, `No máximo ${max} linhas.`).transform((l) => l.filter(Boolean));
const deliverySchema = z.object({
  name: z.string().trim().min(1, "Falta o nome.").max(120),
  buildId: z.union([id, z.literal("")]),
  url: z.string().trim().max(500),
  countries: z.array(z.enum(Object.keys(COUNTRIES) as [string, ...string[]], "País inválido.")).max(10),
  headlines: lines(DELIVERY.headlines, DELIVERY.headline),
  descriptions: lines(DELIVERY.descriptions, DELIVERY.description),
  publishOn: z.union([z.iso.date("Data inválida."), z.literal("")]),
});
export type DeliveryForm = z.input<typeof deliverySchema>;

async function ownDelivery(user: CurrentUser, deliveryId: string, statuses: AgencyDeliveryDoc["status"][]) {
  const d = await AgencyDelivery.findOne({ _id: id.parse(deliveryId), workspaceId: user.workspaceId, deletedAt: null }).lean<AgencyDeliveryDoc>();
  if (!d || !canAccessStore(user.storeAccess, String(d.storeId))) throw new Error("Entrega não encontrada.");
  if (!statuses.includes(d.status)) throw new Error("Esta entrega já avançou. Atualize a página.");
  return d;
}

export async function saveDeliveryAction(storeId: string, deliveryId: string | null, input: DeliveryForm): Promise<ActionResult> {
  return act("editor", async (user) => {
    const v = deliverySchema.parse(input);
    await requireStoreForUser(user, id.parse(storeId), "_id");
    if (v.buildId) {
      const b = await CollectionBuild.findOne({ _id: v.buildId, workspaceId: user.workspaceId, deletedAt: null }).select("storeId importStoreIds").lean();
      if (!b || ![b.storeId, ...(b.importStoreIds ?? [])].some((x) => String(x) === storeId)) throw new Error("Essa montagem não é desta loja.");
    }
    const set = { ...v, buildId: v.buildId ? new Types.ObjectId(v.buildId) : null };
    if (!deliveryId) {
      await AgencyDelivery.create({ ...set, workspaceId: user.workspaceId, storeId, createdBy: who(user) });
      return "Entrega criada.";
    }
    const d = await ownDelivery(user, deliveryId, ["draft", "failed"]);
    if (String(d.storeId) !== storeId) throw new Error("A entrega é de outra loja.");
    await AgencyDelivery.updateOne({ _id: d._id, status: d.status }, { $set: { ...set, status: "draft", error: "", seal: "", approvedAt: null } });
    return "Entrega guardada.";
  });
}

/** O sim do proprietário a uma campanha nova: fica selado com o orçamento, os textos e as imagens desse momento. */
export async function scheduleDeliveryAction(deliveryId: string): Promise<ActionResult> {
  return act("owner", async (user) => {
    const d = await ownDelivery(user, deliveryId, ["draft", "failed"]);
    const s = await agencyStore(user, String(d.storeId));
    if (!modeWrites(s.mode)) throw new Error("A loja tem de estar em Aprovar ou Automática para publicar campanhas.");
    const images = await deliveryImages(d);
    const problems = deliveryProblems({ ...d, images }, { businessName: s.businessName, logoUrl: s.logoUrl, hosts: await storeHosts(d.storeId) });
    if (problems.length) throw new Error(problems[0]);
    const earliest = earliestPublish(dateKeyInTimezone(new Date(), "Europe/Lisbon"));
    const next = { ...d, publishOn: d.publishOn > earliest ? d.publishOn : earliest, budget: s.startBudget, fileIds: images.map((i) => i.fileId), approvedAt: new Date() };
    const r = await AgencyDelivery.updateOne(
      { _id: d._id, status: d.status, updatedAt: d.updatedAt },
      { $set: { status: "scheduled", publishOn: next.publishOn, budget: next.budget, fileIds: next.fileIds, approvedAt: next.approvedAt, approvedBy: who(user), seal: deliverySeal(next, s), error: "" } },
    );
    if (!r.modifiedCount) throw new Error("A entrega mudou entretanto. Atualize a página.");
    return `Agendada para ${next.publishOn.split("-").reverse().join("/")}.`;
  });
}

export async function unscheduleDeliveryAction(deliveryId: string): Promise<ActionResult> {
  return act("editor", async (user) => {
    const d = await ownDelivery(user, deliveryId, ["scheduled"]);
    const r = await AgencyDelivery.updateOne({ _id: d._id, status: "scheduled" }, { $set: { status: "draft", seal: "", approvedAt: null, approvedBy: "", error: "" } });
    if (!r.modifiedCount) throw new Error("Já começou a ser publicada.");
    return "Voltou a rascunho.";
  });
}

export async function removeDeliveryAction(deliveryId: string): Promise<ActionResult> {
  return act("editor", async (user) => {
    const d = await ownDelivery(user, deliveryId, ["draft", "failed"]);
    await AgencyDelivery.updateOne({ _id: d._id, status: d.status }, { $set: { deletedAt: new Date() } });
    return "Entrega retirada. As imagens continuam na Montagem.";
  });
}

/** Depois de confirmar na conta Google o que aconteceu a uma publicação sem resposta. */
export async function resolveDeliveryAction(deliveryId: string, live: boolean): Promise<ActionResult> {
  return act("owner", async (user) => {
    const d = await ownDelivery(user, deliveryId, ["unconfirmed"]);
    await AgencyDelivery.updateOne({ _id: d._id, status: "unconfirmed" }, { $set: live ? { status: "published", publishedAt: new Date(), error: "" } : { status: "draft", campaignId: "", seal: "", approvedAt: null, error: "" } });
  });
}
