import "server-only";
import type { Types } from "mongoose";
import { gate, type GateAction } from "@/lib/agency/gate-core";
import { UnconfirmedError, agencyAccount, googleWritesOn, mutate, readAccount, readCampaignDays, readCampaigns, readChanges, type AgencyAccount, type LiveCampaign } from "@/lib/agency/google";
import { budgetOperation, campaignResource, demandGenOperations, imageOperation, resultResource, statusOperation } from "@/lib/agency/google-core";
import { DELIVERY, campaignName, deliveryProblems, type CountryCode } from "@/lib/agency/launch-core";
import { decide, shiftDay, trackChange, type AgencyCampaign, type AgencyDay } from "@/lib/agency/rules-core";
import { decisionSeal, deliverySeal, sealOk, settingsSeal } from "@/lib/agency/seal";
import { modeWrites } from "@/lib/agency/states";
import { assertNotPaused } from "@/lib/automation-pause";
import { connectToDatabase } from "@/lib/db";
import { dateKeyInTimezone } from "@/lib/store-timezone";
import { AgencyAccountLog } from "@/models/AgencyAccountLog";
import { AgencyDecision, type AgencyDecisionDoc } from "@/models/AgencyDecision";
import { AgencyDelivery, type AgencyDeliveryDoc } from "@/models/AgencyDelivery";
import { AgencyStore, type AgencyStoreDoc } from "@/models/AgencyStore";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { Store } from "@/models/Store";

/** Chave na página Automações: o «Parar» desta rotina e o «Parar tudo» travam tudo o que está aqui. */
export const AGENCY_ROUTINE = "agencia";
const LOCK_MS = 6 * 60_000;
const HISTORY_DAYS = 40;
/** O Google só mostra alterações dos últimos 30 dias, contando com hoje. */
const COMPARE_DAYS = 29;

const message = (e: unknown) => (e instanceof Error ? e.message : "Erro inesperado.").slice(0, 400);

/** Uma passagem de cada vez por loja: duas ao mesmo tempo podiam furar o teto. */
async function withLock<T>(storeId: Types.ObjectId, run: () => Promise<T>): Promise<T> {
  const until = new Date(Date.now() + LOCK_MS);
  const got = await AgencyStore.findOneAndUpdate({ storeId, $or: [{ runningUntil: null }, { runningUntil: { $lt: new Date() } }] }, { $set: { runningUntil: until } }).lean();
  if (!got) throw new Error("A Agência já está a trabalhar nesta loja. Tente daqui a pouco.");
  try {
    return await run();
  } finally {
    await AgencyStore.updateOne({ storeId, runningUntil: until }, { $set: { runningUntil: null } });
  }
}

/** Orçamento diário ligado, sem contar a campanha indicada. Um orçamento por ler conta como infinito: não se sobe às cegas. */
function otherBudgets(live: LiveCampaign[], exceptId: string): number {
  const seen = new Map<string, number>();
  for (const c of live) if (c.id !== exceptId && c.status === "ENABLED") seen.set(c.budgetResource || c.id, c.budget ?? Infinity);
  return [...seen.values()].reduce((a, b) => a + b, 0);
}

async function readyStore(storeId: Types.ObjectId): Promise<AgencyStoreDoc> {
  await assertNotPaused(AGENCY_ROUTINE);
  const s = await AgencyStore.findOne({ storeId }).lean<AgencyStoreDoc>();
  if (!s) throw new Error("A loja não está ligada na Agência.");
  if (!sealOk(settingsSeal(s), s.settingsSeal)) throw new Error("As definições da loja não foram gravadas pela app. Volte a guardá-las nas definições da Agência.");
  return s;
}

const gateBase = (s: AgencyStoreDoc) => ({
  writesOn: googleWritesOn(), mode: s.mode, state: s.state, suspended: s.suspended, breakeven: s.breakeven ?? null, campaignCap: s.campaignCap ?? null, storeCap: s.storeCap ?? null,
});

async function executeDecision(id: Types.ObjectId, account: AgencyAccount): Promise<void> {
  const d = await AgencyDecision.findOneAndUpdate({ _id: id, status: "approved" }, { $set: { status: "executing" } }, { returnDocument: "after" }).lean<AgencyDecisionDoc>();
  if (!d) return;
  const finish = (status: string, error = "") => AgencyDecision.updateOne({ _id: id }, { $set: { status, error, finishedAt: new Date() } });
  const unsure = async (error: string) => {
    await finish("unconfirmed", error);
    // Se a pausa chegou a ser feita, a campanha volta a ser proposta quando a loja reabrir. Se não foi, a marca não conta.
    if (d.action === "pause" && d.byState) await AgencyStore.updateOne({ storeId: d.storeId, "campaigns.id": d.campaignId }, { $set: { "campaigns.$.pausedByState": true } });
  };
  const read = async () => {
    const all = await readCampaigns(account);
    return { all, one: all.find((c) => c.id === d.campaignId) ?? null };
  };
  let sent = false;
  try {
    const s = await readyStore(d.storeId);
    const now = await read();
    const no = gate({
      ...gateBase(s),
      action: d.action as GateAction,
      byState: d.byState,
      before: d.before ?? null,
      after: d.action === "resume" ? (now.one?.budget ?? null) : (d.after ?? null),
      decidedOn: d.dateKey,
      today: dateKeyInTimezone(new Date(), s.timeZone),
      approved: sealOk(decisionSeal(d), d.seal),
      live: now.one,
      otherBudgets: otherBudgets(now.all, d.campaignId),
    });
    if (no) return void (await finish("failed", `Não se alterou nada. ${no}`));

    const budgetMove = d.action === "raise" || d.action === "cut";
    const status = d.action === "resume" ? "ENABLED" : "PAUSED";
    sent = true;
    await mutate(account, [budgetMove ? budgetOperation(account.customerId, now.one!.budgetResource, d.after!) : statusOperation(account.customerId, d.campaignId, status)]);
    const check = (await read()).one;
    const ok = budgetMove ? Math.abs((check?.budget ?? -1) - d.after!) < 0.005 : check?.status === status;
    if (!ok) return void (await unsure("O Google aceitou o pedido, mas a conta ainda não mostra a alteração. Confirme na conta."));

    await finish("done");
    await AgencyStore.updateOne(
      { storeId: d.storeId, "campaigns.id": d.campaignId },
      {
        $set: budgetMove
          ? { "campaigns.$.budget": d.after, "campaigns.$.lastChange": { dateKey: d.dateKey, kind: d.action } }
          : { "campaigns.$.status": status, "campaigns.$.pausedByState": d.action === "pause" && d.byState },
      },
    );
  } catch (e) {
    // Depois de enviado, só uma recusa clara do Google garante que nada mudou.
    if (sent && e instanceof UnconfirmedError) await unsure(message(e));
    else await finish("failed", `Não se alterou nada. ${message(e)}`);
  }
}

/** Executa agora as decisões aprovadas de uma loja, uma a uma: primeiro o que baixa o gasto. */
export async function executeApproved(storeId: Types.ObjectId, ids?: Types.ObjectId[]): Promise<void> {
  await withLock(storeId, () => executeAll(storeId, ids));
}

async function executeAll(storeId: Types.ObjectId, ids?: Types.ObjectId[]) {
  const list = await AgencyDecision.find({ storeId, status: "approved", ...(ids ? { _id: { $in: ids } } : {}) }).select("_id action").lean();
  if (!list.length) return;
  const order = ["pause", "cut", "resume", "raise"];
  list.sort((a, b) => order.indexOf(a.action) - order.indexOf(b.action));
  const account = await agencyAccount(storeId);
  for (const d of list) await executeDecision(d._id, account);
}

/** Guarda o histórico da conta para a página Comparação. Se falhar, as decisões do dia seguem na mesma. */
async function saveAccountLog(s: AgencyStoreDoc, account: AgencyAccount, today: string, live: LiveCampaign[], days: Map<string, AgencyDay[]>): Promise<void> {
  const from = shiftDay(today, -COMPARE_DAYS);
  let set: object;
  try {
    const changes = await readChanges(account, from, today, live);
    const campaigns = live.map((c) => ({ id: c.id, name: c.name, status: c.status, budget: c.budget, sharedBudget: c.sharedBudget, days: days.get(c.id) ?? [] }));
    set = { from, today, changes, campaigns, readAt: new Date(), error: "" };
  } catch (e) {
    set = { error: message(e) };
  }
  await AgencyAccountLog.updateOne({ storeId: s.storeId }, { $set: { ...set, workspaceId: s.workspaceId } }, { upsert: true });
}

/** Lê a conta, decide e guarda. Em Aprovar fica à espera do sim; em Automática executa logo. */
export async function evaluateStore(storeId: Types.ObjectId): Promise<{ decisions: number }> {
  await connectToDatabase();
  return withLock(storeId, async () => {
    try {
      const s = await readyStore(storeId);
      if (s.mode === "off") return { decisions: 0 };
      // Com a loja reservada para esta passagem, o que ainda está «a executar» ficou a meio numa anterior.
      const half = { status: "unconfirmed", error: "A app parou a meio. Confirme na conta Google se a alteração ficou feita." };
      await AgencyDecision.updateMany({ storeId, status: "executing" }, { $set: { ...half, finishedAt: new Date() } });
      await AgencyDelivery.updateMany({ storeId, status: "launching" }, { $set: half });
      const account = await agencyAccount(storeId);
      const info = await readAccount(account);
      if (!info.suspended && !info.active) throw new Error("A conta Google Ads está cancelada ou fechada.");
      const today = dateKeyInTimezone(new Date(), info.timeZone);
      // Marcada à mão ou vista no Google, só o proprietário a tira, em Definições.
      const suspended = info.suspended || s.suspended;
      const [live, days]: [LiveCampaign[], Map<string, AgencyDay[]>] = suspended ? [[], new Map()] : await Promise.all([readCampaigns(account), readCampaignDays(account, shiftDay(today, -HISTORY_DAYS), shiftDay(today, -1))]);

      const previous = new Map(s.campaigns.map((c) => [c.id, c]));
      const campaigns: AgencyCampaign[] = live.map((c) => {
        const p = previous.get(c.id);
        return {
          ...c,
          days: days.get(c.id) ?? [],
          lastChange: trackChange(p ? { budget: p.budget ?? null, lastChange: (p.lastChange as AgencyCampaign["lastChange"]) ?? null } : undefined, c.budget, today),
          pausedByState: c.status === "PAUSED" && Boolean(p?.pausedByState),
        };
      });
      const verdicts = decide({
        state: s.state, suspended, today, breakeven: s.breakeven ?? null, startBudget: s.startBudget, campaignCap: s.campaignCap ?? null, storeCap: s.storeCap ?? null, campaigns,
      });
      const moves = verdicts.flatMap((v) => (v.action === "hold" ? [] : [{ ...v, action: v.action }]));
      const at = new Date();

      // O que ficou por responder deixa de valer: o de outros dias e o que hoje já não se confirma.
      await AgencyDecision.updateMany(
        { storeId, status: { $in: ["proposed", "approved"] }, $nor: moves.length ? moves.map((v) => ({ dateKey: today, campaignId: v.campaignId, action: v.action })) : [{ dateKey: "" }] },
        { $set: { status: "expired", finishedAt: at } },
      );
      const status = s.mode === "simulate" ? "simulated" : s.mode === "approve" ? "proposed" : "approved";
      for (const v of moves) {
        const key = { storeId, dateKey: today, campaignId: v.campaignId, action: v.action };
        const fields = { campaignName: v.campaignName, before: v.before, after: v.after, currency: info.currency, byState: v.byState, reason: v.reason, numbers: v.numbers, status };
        // Uma falhada não mudou nada e pode repetir-se. Uma feita só se repete se for o estado da loja a pedi-la: pode passar a Pause duas vezes no mesmo dia.
        const again: AgencyDecisionDoc["status"][] = ["simulated", "proposed", "expired", "failed", ...(v.byState || v.action === "resume" ? (["done"] as const) : [])];
        const open = await AgencyDecision.updateOne({ ...key, status: { $in: again } }, { $set: { ...fields, finishedAt: null, error: "", seal: "", decidedAt: null, decidedBy: "" } });
        // Se já foi respondida, ou feita pelos números, fica como está.
        if (!open.matchedCount) await AgencyDecision.updateOne(key, { $setOnInsert: { ...key, ...fields, workspaceId: s.workspaceId } }, { upsert: true });
      }

      const byId = new Map(verdicts.map((v) => [v.campaignId, v]));
      const tracked = new Map(campaigns.map((c) => [c.id, c]));
      await AgencyStore.updateOne(
        { storeId },
        {
          $set: {
            // Conta suspensa: guarda-se a última lista conhecida, porque o Google pode já não a mostrar.
            ...(suspended
              ? {}
              : {
                  campaigns: live.map((c) => ({
                    ...c,
                    lastChange: tracked.get(c.id)?.lastChange ?? null,
                    pausedByState: tracked.get(c.id)?.pausedByState ?? false,
                    action: byId.get(c.id)?.action ?? "hold",
                    reason: byId.get(c.id)?.reason ?? "",
                  })),
                }),
            ...(info.suspended ? { suspended: true } : {}),
            timeZone: info.timeZone,
            currency: info.currency,
            checkedAt: at,
            checkError: "",
          },
        },
      );
      if (s.mode === "auto") await executeAll(storeId);
      if (!suspended) await saveAccountLog(s, account, today, live, days);
      return { decisions: moves.length };
    } catch (e) {
      await AgencyStore.updateOne({ storeId }, { $set: { checkError: message(e), checkedAt: new Date() } });
      throw e;
    }
  });
}

async function fetchImage(url: string): Promise<string> {
  const res = await fetch(url, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) });
  if (!res.ok) throw new Error("Uma imagem não abriu.");
  const bytes = Buffer.from(await res.arrayBuffer());
  if (!bytes.length || bytes.length > DELIVERY.imageBytes) throw new Error("Uma imagem está vazia ou passa os 5 MB.");
  return bytes.toString("base64");
}

/** As imagens aprovadas de uma entrega, pela ordem da Montagem. */
export async function deliveryImages(d: { workspaceId: Types.ObjectId; buildId?: Types.ObjectId | null }) {
  if (!d.buildId) return [];
  const rows = await CollectionBuildAsset.find({ workspaceId: d.workspaceId, buildId: d.buildId, kind: "creative", state: "chosen", deletedAt: null }).sort({ position: 1, createdAt: 1 }).lean();
  return rows.map((a) => ({ id: String(a._id), fileId: a.fileId, url: a.url ?? "", name: a.originalName ?? "", width: a.width ?? 0, height: a.height ?? 0, contentType: a.contentType ?? "" }));
}

export async function storeHosts(storeId: Types.ObjectId): Promise<string[]> {
  const s = await Store.findById(storeId).select("shopDomain displayUrl").lean();
  return [s?.shopDomain, s?.displayUrl].filter((x): x is string => Boolean(x));
}

/** Cria a campanha em pausa, confirma-a no Google e só depois a liga. */
async function launchDelivery(id: Types.ObjectId, account: AgencyAccount): Promise<boolean> {
  const found = await AgencyDelivery.findOne({ _id: id, status: "scheduled", deletedAt: null }).lean<AgencyDeliveryDoc>();
  if (!found) return false;
  const set = (o: object) => AgencyDelivery.updateOne({ _id: id }, { $set: o });
  let sent = false;
  let campaignId = "";
  try {
    const s = await readyStore(found.storeId);
    const today = dateKeyInTimezone(new Date(), s.timeZone);
    const no = gate({ ...gateBase(s), action: "launch", byState: false, before: null, after: found.budget ?? null, decidedOn: today, today, approved: sealOk(deliverySeal(found, s), found.seal), live: null, otherBudgets: otherBudgets(await readCampaigns(account), "") });
    // Fica agendada: tenta outra vez na próxima passagem, quando a loja o permitir.
    if (no) {
      await set({ error: `Ainda não saiu. ${no}` });
      return false;
    }

    const images = (await deliveryImages(found)).filter((i) => found.fileIds.includes(i.fileId));
    const problems = deliveryProblems({ ...found, images }, { businessName: s.businessName, logoUrl: s.logoUrl, hosts: await storeHosts(found.storeId) });
    if (images.length !== found.fileIds.length) problems.unshift("As imagens mudaram na Montagem depois da aprovação.");
    if (problems.length) {
      await set({ status: "failed", error: problems[0] });
      return false;
    }

    const claimed = await AgencyDelivery.updateOne({ _id: id, status: "scheduled" }, { $set: { status: "launching", error: "" } });
    if (!claimed.modifiedCount) return false;

    const code = String(id).slice(-8);
    const files = [{ name: `PP-${code}-logo`, url: s.logoUrl }, ...images.map((i, n) => ({ name: `PP-${code}-${n + 1}`, url: i.url }))];
    const assets: string[] = [];
    for (let i = 0; i < files.length; i += 4) {
      const part = await Promise.all(files.slice(i, i + 4).map(async (f) => imageOperation(f.name, await fetchImage(f.url))));
      assets.push(...resultResource(await mutate(account, part), "assetResult"));
    }
    if (assets.length !== files.length) throw new Error("O Google não guardou todas as imagens.");

    const name = campaignName({ id: String(id), name: found.name });
    const operations = demandGenOperations({
      customerId: account.customerId, name, dailyBudget: found.budget!, countries: found.countries as CountryCode[], finalUrl: found.url, businessName: s.businessName,
      headlines: found.headlines, descriptions: found.descriptions, logo: assets[0], images: images.map((img, n) => ({ asset: assets[n + 1], width: img.width, height: img.height })),
    });
    await mutate(account, operations, true);
    await assertNotPaused(AGENCY_ROUTINE);
    sent = true;
    const [resource] = resultResource(await mutate(account, operations), "campaignResult");
    campaignId = resource?.split("/").pop() ?? "";
    await set({ campaignId });
    const made = (await readCampaigns(account)).find((c) => campaignId && campaignResource(account.customerId, c.id) === resource);
    if (!made || made.status !== "PAUSED" || made.sharedBudget || Math.abs((made.budget ?? -1) - found.budget!) > 0.005)
      throw new UnconfirmedError("A campanha foi criada em pausa, mas não ficou como pedido. Confirme na conta antes de a ligar.");
    await mutate(account, [statusOperation(account.customerId, campaignId, "ENABLED")]);
    await set({ status: "published", publishedAt: new Date(), error: "" });
    return true;
  } catch (e) {
    const unsure = sent && (campaignId || e instanceof UnconfirmedError);
    await set({ status: unsure ? "unconfirmed" : "failed", error: campaignId && !(e instanceof UnconfirmedError) ? `A campanha ficou criada em pausa. ${message(e)}` : message(e) });
    return false;
  }
}

async function launchDue(storeId: Types.ObjectId): Promise<number> {
  const s = await AgencyStore.findOne({ storeId }).lean<AgencyStoreDoc>();
  if (!s || !modeWrites(s.mode) || s.suspended || !googleWritesOn()) return 0;
  const due = await AgencyDelivery.find({ storeId, status: "scheduled", deletedAt: null, publishOn: { $lte: dateKeyInTimezone(new Date(), s.timeZone) } }).select("_id").sort({ publishOn: 1 }).lean();
  if (!due.length) return 0;
  return withLock(storeId, async () => {
    const account = await agencyAccount(storeId);
    let n = 0;
    for (const d of due) if (await launchDelivery(d._id, account)) n++;
    return n;
  });
}

/** Passagem da manhã. Sem lojas ligadas não faz nenhum pedido ao Google. */
export async function runAgency(): Promise<{ stores: number; decisions: number; launched: number; failed: number }> {
  await connectToDatabase();
  const stores = await AgencyStore.find({ mode: { $ne: "off" } }).select("storeId").lean();
  const out = { stores: 0, decisions: 0, launched: 0, failed: 0 };
  for (const { storeId } of stores) {
    try {
      if (!(await Store.exists({ _id: storeId, deletedAt: null, status: { $ne: "archived" } }))) continue;
      out.decisions += (await evaluateStore(storeId)).decisions;
      out.launched += await launchDue(storeId);
      out.stores++;
    } catch (e) {
      out.failed++;
      console.error("[agência]", String(storeId), message(e));
    }
  }
  return out;
}
