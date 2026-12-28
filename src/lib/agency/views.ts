import "server-only";
import { Types } from "mongoose";
import { resolvePeriodForStore } from "@/lib/ad-campaign-period";
import { compareWithAccount, type CompareRow } from "@/lib/agency/compare-core";
import { googleWritesOn } from "@/lib/agency/google";
import { deliveryProblems, earliestPublish } from "@/lib/agency/launch-core";
import { adTotals, campaignLines, change, dailySeries, type AdRow, type AdTotals, type CampaignLine, type SeriesPoint } from "@/lib/agency/performance-core";
import { shiftDay, type AgencyNumbers } from "@/lib/agency/rules-core";
import { storeHosts } from "@/lib/agency/run";
import type { AgencyMode, AgencyState } from "@/lib/agency/states";
import type { CurrentUser } from "@/lib/auth";
import { connectToDatabase } from "@/lib/db";
import { moneyToBase } from "@/lib/fx";
import { loadStoreDailyOrderTotalsByDay } from "@/lib/metrics";
import { dateKeysFromResolvedPeriod, type PeriodInput } from "@/lib/period";
import { roleRank } from "@/lib/rbac";
import { activeStoreQueryForUser } from "@/lib/store-scope";
import { dateKeyInTimezone, normalizeStoreTimezone } from "@/lib/store-timezone";
import { AdCampaignDay } from "@/models/AdCampaignDay";
import { AgencyAccountLog, type AgencyAccountLogDoc } from "@/models/AgencyAccountLog";
import { AgencyDecision, type AgencyDecisionDoc, type DecisionStatus } from "@/models/AgencyDecision";
import { AgencyDelivery, type AgencyDeliveryDoc, type DeliveryStatus } from "@/models/AgencyDelivery";
import { AgencyStore, type AgencyStoreDoc } from "@/models/AgencyStore";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { Store } from "@/models/Store";
import { Workspace } from "@/models/Workspace";

/** Um ano inteiro. Um período maior mostra só o último ano, e o ecrã diz isso. */
const MAX_DAYS = 366;

export type AgencyAccess = { canEdit: boolean; isOwner: boolean; writesOn: boolean };
export const agencyAccess = (user: CurrentUser): AgencyAccess => ({ canEdit: roleRank(user.role) >= roleRank("editor"), isOwner: user.role === "owner", writesOn: googleWritesOn() });

export type AgencyStoreView = {
  id: string;
  name: string;
  domain: string;
  enrolled: boolean;
  mode: AgencyMode;
  state: AgencyState;
  stateSince: string | null;
  stateBy: string;
  stateNote: string;
  history: { at: string; by: string; text: string; note: string }[];
  breakeven: number | null;
  startBudget: number;
  campaignCap: number | null;
  storeCap: number | null;
  suspended: boolean;
  suspendedStep: number;
  businessName: string;
  logoUrl: string;
  countries: string[];
  competitors: { name: string; url: string }[];
  currency: string;
  /** Orçamento diário das campanhas ligadas, na última leitura do Google. */
  dailyBudget: number | null;
  checkedAt: string | null;
  checkError: string;
};

const iso = (d: Date | null | undefined) => (d ? new Date(d).toISOString() : null);
type StoreLean = { _id: Types.ObjectId; name: string; shopDomain?: string | null; displayUrl?: string | null; ianaTimezone?: string | null };

function storeView(s: StoreLean, a: AgencyStoreDoc | undefined): AgencyStoreView {
  const on = a?.campaigns.filter((c) => c.status === "ENABLED") ?? [];
  return {
    id: String(s._id),
    name: s.name,
    domain: s.displayUrl || s.shopDomain || "",
    enrolled: Boolean(a && a.mode !== "off"),
    mode: a?.mode ?? "off",
    state: a?.state ?? "maintain",
    stateSince: iso(a?.stateSince),
    stateBy: a?.stateBy ?? "",
    stateNote: a?.stateNote ?? "",
    history: (a?.history ?? []).map((h) => ({ at: iso(h.at) ?? "", by: h.by ?? "", text: h.text ?? "", note: h.note ?? "" })).reverse(),
    breakeven: a?.breakeven ?? null,
    startBudget: a?.startBudget ?? 20,
    campaignCap: a?.campaignCap ?? null,
    storeCap: a?.storeCap ?? null,
    suspended: a?.suspended ?? false,
    suspendedStep: a?.suspendedStep ?? 0,
    businessName: a?.businessName ?? "",
    logoUrl: a?.logoUrl ?? "",
    countries: [...(a?.countries ?? [])],
    competitors: (a?.competitors ?? []).map((c) => ({ name: c.name ?? "", url: c.url ?? "" })),
    currency: a?.currency || "USD",
    dailyBudget: on.length ? on.reduce((n, c) => n + (c.budget ?? 0), 0) : null,
    checkedAt: iso(a?.checkedAt),
    checkError: a?.checkError ?? "",
  };
}

async function loadScope(user: CurrentUser, storeId?: string | null) {
  await connectToDatabase();
  const stores = await Store.find(activeStoreQueryForUser(user)).select("name shopDomain displayUrl ianaTimezone").sort({ name: 1 }).lean<StoreLean[]>();
  const agency = await AgencyStore.find({ storeId: { $in: stores.map((s) => s._id) } }).lean<AgencyStoreDoc[]>();
  const by = new Map(agency.map((a) => [String(a.storeId), a]));
  const one = storeId ? stores.find((s) => String(s._id) === storeId) : undefined;
  return { stores: one ? [one] : stores, by, selected: one ? String(one._id) : null };
}

/** Lojas do utilizador na Agência; com uma loja escolhida, só essa em `store`. */
export async function loadAgencyStores(user: CurrentUser, storeId?: string | null): Promise<{ stores: AgencyStoreView[]; store: AgencyStoreView | null }> {
  const { stores, by, selected } = await loadScope(user, storeId);
  const list = stores.map((s) => storeView(s, by.get(String(s._id))));
  return { stores: list, store: selected ? list[0] : null };
}

export type Compared = { now: AdTotals & { revenue: number; storeRoas: number | null }; delta: Record<"revenue" | "storeRoas" | "roas" | "spend" | "impressions" | "clicks" | "conversions" | "ctr" | "cpc" | "cpa", number | null>; revenueDiff: number };
export type StoreLine = { store: AgencyStoreView; totals: Compared["now"]; share: number };
export type CampaignView = CampaignLine & { budget: number | null; budgetCurrency: string; action: string; reason: string };
export type PerformanceView = {
  currency: string;
  /** O período pedido era maior do que um ano. */
  cut: boolean;
  includesToday: boolean;
  syncedAt: string | null;
  store: AgencyStoreView | null;
  overall: Compared;
  series: SeriesPoint[];
  stores: StoreLine[];
  campaigns: CampaignView[];
  pending: number;
};

/** Números do ecrã Performance. Só lê o que a app já tem gravado: não faz nenhum pedido ao Google. */
export async function loadPerformance(user: CurrentUser, storeId: string | null, period: PeriodInput): Promise<PerformanceView> {
  const { stores, by, selected } = await loadScope(user, storeId);
  const workspace = await Workspace.findById(user.workspaceId).select("baseCurrency").lean();
  const currency = workspace?.baseCurrency ?? "EUR";

  const ranges = stores.map((s) => {
    const tz = normalizeStoreTimezone(s.ianaTimezone);
    const today = dateKeyInTimezone(new Date(), tz);
    const keys = dateKeysFromResolvedPeriod(resolvePeriodForStore(period, tz), MAX_DAYS + 1).filter((k) => k <= today);
    const cut = keys.length > MAX_DAYS;
    if (cut) keys.splice(0, keys.length - MAX_DAYS);
    const first = keys[0] ?? today;
    const span = keys.length ? Math.round((Date.parse(keys[keys.length - 1]) - Date.parse(first)) / 86_400_000) + 1 : 1;
    return { store: s, today, keys, cut, before: keys.map((k) => shiftDay(k, -span)) };
  });
  const all = ranges.flatMap((r) => [...r.keys, ...r.before]).sort();
  const docs = all.length
    ? await AdCampaignDay.find({ storeId: { $in: stores.map((s) => s._id) }, platform: "google", dateKey: { $gte: all[0], $lte: all[all.length - 1] } })
        .select("storeId campaignId campaignName status dateKey spend impressions clicks conversions conversionValue currency syncedAt")
        .lean()
    : [];

  // Um câmbio por moeda, o do último dia do período: chega para comparar e evita um pedido por linha.
  const fx = new Map<string, number>();
  for (const c of new Set(docs.map((d) => d.currency ?? "USD"))) fx.set(c, (await moneyToBase(1000, c, currency, all[all.length - 1])) / 1000);

  let syncedAt: Date | null = null;
  const rows = new Map<string, AdRow[]>();
  for (const d of docs) {
    const rate = fx.get(d.currency ?? "USD") ?? 1;
    const id = String(d.storeId);
    if (d.syncedAt && (!syncedAt || d.syncedAt > syncedAt)) syncedAt = d.syncedAt;
    const row: AdRow = {
      campaignId: d.campaignId, campaignName: d.campaignName ?? "", status: d.status ?? "", dateKey: d.dateKey,
      spend: (d.spend ?? 0) * rate, impressions: d.impressions ?? 0, clicks: d.clicks ?? 0, conversions: d.conversions ?? 0, value: (d.conversionValue ?? 0) * rate,
    };
    const list = rows.get(id);
    if (list) list.push(row);
    else rows.set(id, [row]);
  }

  const parts = await Promise.all(
    ranges.map(async (r) => {
      const id = String(r.store._id);
      const span = [...r.before, ...r.keys].sort();
      const orders = span.length ? await loadStoreDailyOrderTotalsByDay(user.workspaceId, id, span[0], span[span.length - 1]) : null;
      const revenue = new Map([...(orders ?? [])].map(([k, v]) => [k, v.revenue]));
      const pick = (keys: string[]) => {
        const set = new Set(keys);
        return { ads: (rows.get(id) ?? []).filter((x) => set.has(x.dateKey)), revenue: keys.reduce((n, k) => n + (revenue.get(k) ?? 0), 0) };
      };
      return { ...r, id, daily: revenue, now: pick(r.keys), prev: pick(r.before) };
    }),
  );

  const sum = (list: { ads: AdRow[]; revenue: number }[]) => {
    const t = adTotals(list.flatMap((x) => x.ads));
    const revenue = list.reduce((n, x) => n + x.revenue, 0);
    return { ...t, revenue, storeRoas: t.spend > 0 ? revenue / t.spend : null };
  };
  const now = sum(parts.map((p) => p.now));
  const prev = sum(parts.map((p) => p.prev));
  const names = ["revenue", "storeRoas", "roas", "spend", "impressions", "clicks", "conversions", "ctr", "cpc", "cpa"] as const;
  const delta = Object.fromEntries(names.map((k) => [k, change(now[k], prev[k])])) as Compared["delta"];

  const keys = [...new Set(parts.flatMap((p) => p.keys))].sort();
  const daily = new Map<string, number>();
  for (const p of parts) for (const k of p.keys) daily.set(k, (daily.get(k) ?? 0) + (p.daily.get(k) ?? 0));

  const a = selected ? by.get(selected) : undefined;
  const seen = new Map((a?.campaigns ?? []).map((c) => [c.id, c]));
  return {
    currency,
    cut: ranges.some((r) => r.cut),
    includesToday: parts.some((p) => p.keys.includes(p.today)),
    syncedAt: iso(syncedAt),
    store: selected ? storeView(stores[0], a) : null,
    overall: { now, delta, revenueDiff: now.revenue - prev.revenue },
    series: dailySeries(keys, parts.flatMap((p) => p.now.ads), daily),
    stores: parts
      .map((p) => {
        const totals = sum([p.now]);
        return { store: storeView(p.store, by.get(p.id)), totals, share: now.spend > 0 ? (totals.spend / now.spend) * 100 : 0 };
      })
      .sort((x, y) => y.totals.spend - x.totals.spend || y.totals.revenue - x.totals.revenue),
    campaigns: selected
      ? campaignLines(parts[0].now.ads).map((c) => {
          const s = seen.get(c.id);
          return { ...c, active: s ? s.status === "ENABLED" : c.active, name: s?.name || c.name, budget: s?.budget ?? null, budgetCurrency: a?.currency || "USD", action: s?.action ?? "", reason: s?.reason ?? "" };
        })
      : [],
    pending: await AgencyDecision.countDocuments({ storeId: { $in: stores.map((s) => s._id) }, status: "proposed" }),
  };
}

export type DecisionView = {
  id: string; storeId: string; storeName: string; dateKey: string; campaignName: string; action: "raise" | "cut" | "pause" | "resume";
  before: number | null; after: number | null; currency: string; byState: boolean; reason: string; numbers: AgencyNumbers | null; status: DecisionStatus; decidedBy: string; error: string;
  /** Por confirmar há 3 dias ou menos: depois disso a leitura diária já trabalha com o que está no Google. */
  toCheck: boolean;
};

export async function loadDecisions(user: CurrentUser, storeId: string | null): Promise<{ stores: AgencyStoreView[]; store: AgencyStoreView | null; decisions: DecisionView[] }> {
  const { stores, store } = await loadAgencyStores(user, storeId);
  const name = new Map(stores.map((s) => [s.id, s.name]));
  const rows = await AgencyDecision.find({ storeId: { $in: stores.map((s) => new Types.ObjectId(s.id)) } }).sort({ dateKey: -1, createdAt: -1 }).limit(200).lean<AgencyDecisionDoc[]>();
  const recent = shiftDay(dateKeyInTimezone(new Date(), "Europe/Lisbon"), -3);
  return {
    stores,
    store,
    decisions: rows.map((d) => ({
      id: String(d._id), storeId: String(d.storeId), storeName: name.get(String(d.storeId)) ?? "", dateKey: d.dateKey, campaignName: d.campaignName ?? "", action: d.action,
      before: d.before ?? null, after: d.after ?? null, currency: d.currency || "USD", byState: d.byState, reason: d.reason ?? "", numbers: (d.numbers as AgencyNumbers | null) ?? null,
      status: d.status, decidedBy: d.decidedBy ?? "", error: d.error ?? "", toCheck: d.status === "unconfirmed" && d.dateKey >= recent,
    })),
  };
}

export type ComparisonView = { store: AgencyStoreView | null; rows: CompareRow[]; from: string; readAt: string | null; error: string; currency: string; breakeven: number | null };

/** O que se fez na conta e o que as regras diriam. Só lê o que já está guardado: não faz nenhum pedido ao Google. */
export async function loadComparison(user: CurrentUser, storeId: string | null): Promise<ComparisonView & { stores: AgencyStoreView[] }> {
  const { stores, store } = await loadAgencyStores(user, storeId);
  const out = { stores, store, rows: [], from: "", readAt: null, error: "", currency: store?.currency ?? "USD", breakeven: store?.breakeven ?? null };
  const log = store ? await AgencyAccountLog.findOne({ storeId: store.id, workspaceId: user.workspaceId }).lean<AgencyAccountLogDoc>() : null;
  if (!store || !log) return out;
  // O que a própria app fez no Google não é uma decisão da agência.
  const done = await AgencyDecision.find({ storeId: store.id, status: "done", dateKey: { $gte: log.from || "9999" } }).select("campaignId dateKey").lean();
  const own = new Set(done.map((d) => `${d.campaignId} ${d.dateKey}`));
  const rows =
    log.readAt && store.breakeven
      ? compareWithAccount({
          campaigns: log.campaigns, changes: log.changes, from: log.from, today: log.today,
          rules: { breakeven: store.breakeven, startBudget: store.startBudget, campaignCap: store.campaignCap, storeCap: store.storeCap },
        }).filter((r) => !r.agency || !own.has(`${r.campaignId} ${r.dateKey}`))
      : [];
  return { ...out, rows, from: log.from, readAt: iso(log.readAt), error: log.error ?? "" };
}

export type DeliveryView = {
  id: string; storeId: string; storeName: string; buildId: string; name: string; url: string; countries: string[]; headlines: string[]; descriptions: string[];
  publishOn: string; status: DeliveryStatus; budget: number | null; error: string; approvedBy: string; publishedAt: string | null; createdAt: string; images: string[]; problems: string[];
};
export type BuildOption = { id: string; label: string; images: number; url: string };

export async function loadDeliveries(user: CurrentUser, storeId: string | null): Promise<{ stores: AgencyStoreView[]; store: AgencyStoreView | null; deliveries: DeliveryView[]; builds: BuildOption[]; earliest: string }> {
  const { stores, store } = await loadAgencyStores(user, storeId);
  const ids = stores.map((s) => new Types.ObjectId(s.id));
  const docs = await AgencyDelivery.find({ workspaceId: user.workspaceId, storeId: { $in: ids }, deletedAt: null }).sort({ createdAt: -1 }).limit(200).lean<AgencyDeliveryDoc[]>();
  const candidates = store ? await CollectionBuild.find({ workspaceId: user.workspaceId, deletedAt: null }).select("tag title storeId importStoreIds importCollectionUrls").sort({ updatedAt: -1 }).limit(200).lean() : [];
  const mine = candidates.filter((b) => String(b.storeId) === store!.id || (b.importStoreIds ?? []).some((x) => String(x) === store!.id));
  const buildIds = [...new Set([...docs.map((d) => String(d.buildId ?? "")), ...mine.map((b) => String(b._id))])].filter(Boolean).map((x) => new Types.ObjectId(x));
  const assets = buildIds.length
    ? await CollectionBuildAsset.find({ workspaceId: user.workspaceId, buildId: { $in: buildIds }, kind: "creative", state: "chosen", deletedAt: null }).select("buildId originalName width height contentType").sort({ position: 1, createdAt: 1 }).lean()
    : [];
  const images = new Map<string, typeof assets>();
  for (const a of assets) images.set(String(a.buildId), [...(images.get(String(a.buildId)) ?? []), a]);

  const hosts = new Map(await Promise.all([...new Set(docs.map((d) => String(d.storeId)))].map(async (id) => [id, await storeHosts(new Types.ObjectId(id))] as const)));
  const deliveries = docs.map((d): DeliveryView => {
    const s = stores.find((x) => x.id === String(d.storeId))!;
    const own = images.get(String(d.buildId ?? "")) ?? [];
    return {
      id: String(d._id), storeId: s.id, storeName: s.name, buildId: String(d.buildId ?? ""), name: d.name, url: d.url, countries: [...d.countries], headlines: [...d.headlines], descriptions: [...d.descriptions],
      publishOn: d.publishOn, status: d.status, budget: d.budget ?? null, error: d.error ?? "", approvedBy: d.approvedBy ?? "", publishedAt: iso(d.publishedAt), createdAt: iso(d.createdAt)!,
      images: own.map((a) => String(a._id)),
      problems: deliveryProblems(
        { ...d, images: own.map((a) => ({ id: String(a._id), name: a.originalName ?? "", width: a.width ?? 0, height: a.height ?? 0, contentType: a.contentType ?? "" })) },
        { businessName: s.businessName, logoUrl: s.logoUrl, hosts: hosts.get(s.id) ?? [] },
      ),
    };
  });
  return {
    stores,
    store,
    deliveries,
    builds: mine
      .map((b) => ({ id: String(b._id), label: `${b.tag} · ${b.title}`, images: images.get(String(b._id))?.length ?? 0, url: String((b.importCollectionUrls as Record<string, string> | null)?.[store!.id] ?? "") }))
      .filter((b) => b.images > 0),
    earliest: earliestPublish(dateKeyInTimezone(new Date(), "Europe/Lisbon")),
  };
}
