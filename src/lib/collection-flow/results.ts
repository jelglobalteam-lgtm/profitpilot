import "server-only";
import mongoose from "mongoose";
import { extractCollectionHandlesFromUrls } from "@/lib/collection-url-match";
import { shiftDay } from "@/lib/agency/rules-core";
import { normalizeCampaignId } from "@/lib/ad-campaign-landing-sync";
import { buildStoreBerAnalysis } from "@/lib/ber-analysis";
import { CHECKPOINTS, activityText, isDue, measure, windowOf, type Checkpoint, type Result, type SalesReading, type SpendReading } from "@/lib/collection-flow/results-core";
import { connectToDatabase } from "@/lib/db";
import { moneyToBase } from "@/lib/fx";
import { appPublicBaseUrl } from "@/lib/shopify-webhook";
import { dateKeyInTimezone, normalizeStoreTimezone, zonedEndOfDay, zonedStartOfDay } from "@/lib/store-timezone";
import { requestOutbox } from "@/lib/whatsapp-outbox";
import { lisbonDay } from "@/lib/whatsapp-outbox-core";
import { AdCampaignDay } from "@/models/AdCampaignDay";
import { AdCampaignTarget } from "@/models/AdCampaignTarget";
import { AgencyPackage, type AgencyPackageDoc } from "@/models/AgencyPackage";
import { CollectionBuild } from "@/models/CollectionBuild";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";
import { Store } from "@/models/Store";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppOutbox } from "@/models/WhatsAppOutbox";

export const RESULTS_ROUTINE = "resultados";
export const ACTIVITY_ROUTINE = "resumo_colecoes";

async function readSales(p: AgencyPackageDoc, from: string, to: string, end: Date): Promise<{ sales: SalesReading | null; feeRate: number; currency: string }> {
  const [build, a] = await Promise.all([
    CollectionBuild.findById(p.buildId).select("importItems").lean(),
    buildStoreBerAnalysis(String(p.workspaceId), String(p.storeId), { period: "custom", from, to }),
  ]);
  if (!a) return { sales: null, feeRate: 0, currency: "EUR" };
  const ids = new Set(((build?.importItems ?? []) as { baseProductId?: string }[]).flatMap((i) => (i.baseProductId ? [i.baseProductId] : [])));
  const rows = a.rows.filter((r) => ids.has(r.key));
  const sum = (f: (r: (typeof rows)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
  return {
    sales: {
      units: sum((r) => r.units), revenue: sum((r) => r.real.price * r.units), margin: sum((r) => r.real.margin * r.units),
      missingCostUnits: a.costsByProductAvailable ? sum((r) => r.unitsMissingCost) : sum((r) => r.units),
      complete: ids.size > 0 && a.ordersReadAt != null && new Date(a.ordersReadAt) > end,
    },
    feeRate: a.totals.adSpend ? a.totals.agencyFee / a.totals.adSpend : 0,
    currency: a.currency,
  };
}

/** Gasto das campanhas que levam à página da coleção. */
async function readSpend(p: AgencyPackageDoc, from: string, to: string, end: Date, feeRate: number, currency: string): Promise<SpendReading> {
  const [handle] = extractCollectionHandlesFromUrls([p.url]);
  const targets = handle ? await AdCampaignTarget.find({ storeId: p.storeId, collectionHandles: handle }).select("platform campaignId collectionHandles").lean() : [];
  const mine = new Set(targets.map((t) => `${t.platform}:${normalizeCampaignId(t.campaignId)}`));
  const days = mine.size ? await AdCampaignDay.find({ storeId: p.storeId, dateKey: { $gte: from, $lte: to } }).select("platform campaignId spend currency syncedAt").lean() : [];
  const rows = days.filter((d) => mine.has(`${d.platform}:${normalizeCampaignId(d.campaignId)}`));
  const byCurrency = new Map<string, number>();
  for (const r of rows) byCurrency.set(r.currency ?? "USD", (byCurrency.get(r.currency ?? "USD") ?? 0) + (r.spend ?? 0));
  let spend = 0;
  for (const [c, v] of byCurrency) spend += await moneyToBase(v, c, currency, to);
  // Só se dá por lido quando houve uma leitura dos anúncios da loja depois de o último dia fechar.
  const complete = mine.size > 0 && Boolean(await AdCampaignDay.exists({ storeId: p.storeId, syncedAt: { $gt: end } }));
  // Uma campanha sem nenhum dia de gasto no período não serve de prova: conta como em falta.
  return { campaigns: rows.length ? mine.size : 0, spend, fee: spend * feeRate, shared: targets.some((t) => t.collectionHandles.some((h) => h !== handle)), complete };
}

/** Mede aos 7 e aos 14 dias as coleções com «Campaign live». Repete enquanto faltarem valores, até 3 dias. */
export async function measureResults(now = new Date()): Promise<{ measured: number; failed: number }> {
  await connectToDatabase();
  const rows = await AgencyPackage.find({ liveAt: { $gt: new Date(now.getTime() - 25 * 86_400_000) } }).lean();
  const stores = new Map((await Store.find({ _id: { $in: rows.map((r) => r.storeId) } }).select("ianaTimezone").lean()).map((s) => [String(s._id), normalizeStoreTimezone(s.ianaTimezone)]));
  let measured = 0;
  let failed = 0;
  for (const p of rows) {
    const tz = stores.get(String(p.storeId));
    if (!tz || !p.liveAt) continue;
    const live = dateKeyInTimezone(p.liveAt, tz);
    const today = dateKeyInTimezone(now, tz);
    for (const days of CHECKPOINTS) {
      if (!isDue(live, days, today) || resultOf(p, days)?.final) continue;
      try {
        const { from, to } = windowOf(live, days);
        const end = zonedEndOfDay(to, tz);
        const { sales, feeRate, currency } = await readSales(p, from, to, end);
        const ads = await readSpend(p, from, to, end, feeRate, currency);
        await AgencyPackage.updateOne({ _id: p._id }, { $set: { [`results.d${days}`]: { ...measure(live, days, today, sales, ads, now), currency } } });
        measured++;
      } catch (e) {
        failed++;
        console.error("[resultados]", String(p._id), days, e instanceof Error ? e.message : e);
      }
    }
  }
  return { measured, failed };
}

export type StoredResult = Result & { currency: string };
export const resultOf = (p: Pick<AgencyPackageDoc, "results">, days: Checkpoint) => ((p.results ?? {}) as Record<string, StoredResult | undefined>)[`d${days}`] ?? null;

/** Uma vez por dia: o que se aprovou, publicou e enviou ontem, no grupo da equipa. Sem movimento não envia nada. */
export async function queueActivitySummary(now = new Date()): Promise<{ queued: number }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId teamChatJid").lean();
  if (!bridge?.teamChatJid) return { queued: 0 };
  const workspaceId = new mongoose.Types.ObjectId(String(bridge.workspaceId));
  const day = shiftDay(lisbonDay(now), -1);
  const ref = `resumo|${day}`;
  if (await WhatsAppOutbox.exists({ workspaceId, kind: "resumo", ref })) return { queued: 0 };
  const at = { $gte: zonedStartOfDay(day, "Europe/Lisbon"), $lte: zonedEndOfDay(day, "Europe/Lisbon") };
  const [decided, published, sent] = await Promise.all([
    ResearchSuggestion.find({ workspaceId, "decision.at": at }).select("title pageName status decision").lean(),
    CollectionBuild.find({ workspaceId, approvalFlow: true, publishedAt: at, "publication.status": "publicada" }).select("title publication").lean(),
    AgencyPackage.find({ workspaceId, approvedAt: at }).select("title approvedByName").lean(),
  ]);
  const text = activityText(
    {
      approved: decided.filter((d) => d.status === "aprovada").map((d) => ({ by: d.decision?.byName ?? "", title: d.title || d.pageName || "" })),
      rejected: decided.filter((d) => d.status === "rejeitada").length,
      published: published.map((b) => ({ by: b.publication?.byName ?? "", title: b.title })),
      sent: sent.map((p) => ({ by: p.approvedByName ?? "", title: p.title })),
    },
    `${appPublicBaseUrl() ?? "https://profitpilot-topaz.vercel.app"}/operacao/montagem`,
  );
  if (!text) return { queued: 0 };
  const r = await requestOutbox({ workspaceId, destino: "equipa", text, requestedBy: "avisos", reason: "Resumo diário das coleções", kind: "resumo", ref });
  if (!r.ok) throw new Error(r.error);
  return { queued: 1 };
}
