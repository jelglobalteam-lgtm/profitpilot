import "server-only";
import mongoose from "mongoose";
import { loadPause } from "@/lib/automation-pause";
import { pauseNotice } from "@/lib/automation-pause-core";
import { connectToDatabase } from "@/lib/db";
import {
  FOUND_BY_CLAUDE, METHOD_KEYS, RADAR_DEFAULTS, RADAR_ROUTINE, RUN_STALE_MS, SPEND_FORMULA,
  adMetrics, cleanFilters, groupAds, isMethod, planTargets, radarTag, selectAds, type RadarAd, type RadarMethod, type RadarRules, type RunScope,
} from "@/lib/radar/core";
import { clothesFilter } from "@/lib/radar/clothes";
import { OPEN_STATUSES } from "@/lib/radar/decision-core";
import { enrichSuggestions } from "@/lib/radar/enrich";
import { inParallel } from "@/lib/radar/parallel";
import { MetaError, searchAds, tokenExpiry } from "@/lib/radar/meta";
import { CompetitorStore } from "@/models/CompetitorStore";
import { RadarSettings } from "@/models/RadarSettings";
import { ResearchKeyword } from "@/models/ResearchKeyword";
import { ResearchRun } from "@/models/ResearchRun";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";

type Id = mongoose.Types.ObjectId;
/** A função pode correr 300 s: aos 200 já não se começa outra procura. */
const BUDGET_MS = 200_000;
/** E aos 220 já não se lê outra imagem. */
const ENRICH_MS = 220_000;
const PARALLEL = 3;
/** Quantos dos que ficaram de fora se guardam para mostrar. */
const LEFT_OUT = 30;
const PAGES = 3;
/** A Meta dá primeiro os mais recentes, e um método por link traz muitos mais anúncios do que uma palavra. */
const METHOD_PAGES = 5;

const isOpen = (s: string) => (OPEN_STATUSES as readonly string[]).includes(s);
const metaToken = () => process.env.META_AD_LIBRARY_TOKEN?.trim() ?? "";
export const radarReady = () => Boolean(metaToken());

export async function loadRadarSettings(workspaceId: Id): Promise<RadarRules & { enabled: boolean; limit: number; onlyClothes: boolean; methods: RadarMethod[]; methodSeen: Record<string, Date>; countries: string[]; tokenExpiresAt: Date | null }> {
  await connectToDatabase();
  const s = await RadarSettings.findOne({ workspaceId }).lean();
  return {
    enabled: s?.enabled ?? false,
    countries: s?.countries?.length ? s.countries : RADAR_DEFAULTS.countries,
    cpmEur: s?.cpmEur ?? RADAR_DEFAULTS.cpmEur,
    // Uma lista vazia guardada é uma escolha: não volta à de origem.
    ignored: s?.ignored ?? RADAR_DEFAULTS.ignored,
    filters: cleanFilters(s?.filters),
    methods: s?.methods ? s.methods.filter(isMethod) : METHOD_KEYS,
    onlyClothes: s?.onlyClothes ?? false,
    limit: s?.limit ?? RADAR_DEFAULTS.limit,
    methodSeen: (s?.methodSeen as Record<string, Date> | undefined) ?? {},
    tokenExpiresAt: s?.tokenExpiresAt ?? null,
  };
}

export type RunRequest = { workspaceId: Id; trigger: "horario" | "botao"; scope: RunScope & { label?: string }; by?: { id: string; name: string } };

/** Reserva a pesquisa. Só há uma de cada vez por espaço de trabalho; uma que ficou a meio deixa de contar ao fim de 10 minutos. */
export async function reserveRun(r: RunRequest, now = new Date()): Promise<{ ok: true; id: Id } | { ok: false; error: string }> {
  await connectToDatabase();
  if (!radarReady()) return { ok: false, error: "Falta ligar a chave da Meta. O radar ainda não pesquisa." };
  const pause = await loadPause(RADAR_ROUTINE);
  if (pause.paused) return { ok: false, error: pauseNotice(pause) };
  // O índice que garante uma de cada vez tem de existir antes da primeira reserva.
  await ResearchRun.createIndexes();
  await ResearchRun.updateMany(
    { workspaceId: r.workspaceId, running: true, startedAt: { $lt: new Date(now.getTime() - RUN_STALE_MS) } },
    { $set: { running: false, status: "falhou", error: "A pesquisa foi cortada a meio.", finishedAt: now } },
  );
  try {
    const doc = await ResearchRun.create({
      workspaceId: r.workspaceId, trigger: r.trigger, scope: r.scope, startedAt: now, requestedBy: r.by?.id ?? null, requestedByName: r.by?.name ?? "",
    });
    return { ok: true, id: doc._id };
  } catch (e) {
    if ((e as { code?: number }).code === 11000) return { ok: false, error: "Já há uma pesquisa a correr." };
    throw e;
  }
}

/** Faz a pesquisa reservada. Nunca lança: o resultado fica no registo. */
export async function executeRun(id: Id): Promise<{ found: number; failed: boolean; error: string }> {
  const started = Date.now();
  const out = { found: 0, failed: false, error: "" };
  let status: "feita" | "incompleta" | "falhou" = "feita";
  let searched = 0;
  let total = 0;
  let adsRead = 0;
  try {
    await connectToDatabase();
    const run = await ResearchRun.findById(id).lean();
    if (!run?.running) return out;
    const workspaceId = run.workspaceId;
    const token = metaToken();
    const [settings, keywords, competitors, expires] = await Promise.all([
      loadRadarSettings(workspaceId),
      ResearchKeyword.find({ workspaceId, deletedAt: null }).select("text country radarSearchedAt").lean(),
      CompetitorStore.find({ workspaceId, deletedAt: null, facebookPageId: { $nin: ["", null] }, status: { $ne: "discarded" }, activity: { $ne: "inactive" } })
        .select("name competitorLink facebookPageId country radarSearchedAt").lean(),
      tokenExpiry(token),
    ]);
    if (expires) await RadarSettings.updateOne({ workspaceId }, { $set: { tokenExpiresAt: expires } }, { upsert: true });
    const targets = planTargets({
      scope: { kind: run.scope?.kind ?? "tudo", value: run.scope?.value ?? "" },
      countries: settings.countries,
      methods: settings.methods,
      methodSeen: settings.methodSeen,
      keywords: keywords.map((k) => ({ id: String(k._id), text: k.text, country: k.country ?? "", searchedAt: k.radarSearchedAt ?? null })),
      competitors: competitors.map((c) => ({ id: String(c._id), name: c.name || c.competitorLink, pageId: c.facebookPageId ?? "", country: String(c.country ?? ""), searchedAt: c.radarSearchedAt ?? null })),
    });
    total = targets.length;
    if (!total) throw new Error("Não há nada para procurar: ligue um método, junte palavras ou a página de Facebook de um concorrente.");

    const today = new Date().toISOString().slice(0, 10);
    // O primeiro dia também conta: com 14 dias, o mais recente que serve começou há 13.
    const startedUntil = new Date(Date.now() - ((settings.filters.minDays ?? 1) - 1) * 86_400_000).toISOString().slice(0, 10);
    const ads: RadarAd[] = [];
    const methodOf = new Map<string, string>();
    const problems = new Set<string>();
    const halt = async () => Date.now() - started > BUDGET_MS || (await loadPause(RADAR_ROUTINE)).paused;
    await inParallel(targets, PARALLEL, halt, async (t) => {
      try {
        const got = await searchAds({ country: t.country, terms: t.terms, exact: t.exact, pageId: t.pageId, startedUntil, pages: t.kind === "metodo" ? METHOD_PAGES : PAGES }, token);
        ads.push(...got);
        const method = t.kind === "metodo" ? t.id.split("_")[0] : t.kind;
        for (const a of got) if (!methodOf.has(a.id)) methodOf.set(a.id, method);
        searched++;
        const mark = { $set: { radarSearchedAt: new Date() } };
        if (t.kind === "metodo") await RadarSettings.updateOne({ workspaceId }, { $set: { [`methodSeen.${t.id}`]: new Date() } }, { upsert: true });
        else await (t.kind === "palavra" ? ResearchKeyword.updateOne({ _id: t.id }, mark) : CompetitorStore.updateOne({ _id: t.id }, mark));
      } catch (e) {
        problems.add(e instanceof MetaError ? e.message : "Uma das procuras falhou.");
        if (e instanceof MetaError && e.fatal) return "stop";
      }
    });
    adsRead = ads.length;

    const grouped = groupAds(ads);
    const known = await ResearchSuggestion.find({ workspaceId, $or: [{ adId: { $in: grouped.map((g) => g.id) } }, { piece: { $in: grouped.map((g) => g.piece) } }] })
      .select("adId piece status").lean();
    const now = new Date();
    // Os que ainda esperam aprovação ficam com os números de hoje; os já decididos não se tocam.
    for (const k of known.filter((x) => isOpen(x.status) && x.adId)) {
      const g = grouped.find((x) => x.id === k.adId || x.piece === k.piece);
      if (g?.reach == null) continue;
      const m = adMetrics(g, today, settings.cpmEur);
      await ResearchSuggestion.updateOne(
        { _id: k._id, status: { $in: OPEN_STATUSES } },
        { $set: { reach: g.reach, spendEur: m.spendEur, days: m.days, perDay: m.perDay, versions: g.versions, formula: SPEND_FORMULA }, $addToSet: { countries: { $each: g.countries } }, $push: { readings: { $each: [{ at: now, reach: g.reach }], $slice: -20 } } },
      );
    }
    const passed = selectAds({
      ads, today, settings, limit: Infinity,
      seenAds: new Set(known.map((k) => k.adId).filter((x): x is string => !!x)),
      seenPieces: new Set(known.map((k) => k.piece)),
    });
    const isClothes = settings.onlyClothes ? clothesFilter(ads) : () => true;
    const hits = passed.filter(isClothes).slice(0, settings.limit);
    const leftOut = passed.filter((h) => !isClothes(h));
    await ResearchRun.updateOne({ _id: id }, { $set: { leftOutTotal: leftOut.length, leftOut: leftOut.slice(0, LEFT_OUT).map((h) => ({ adId: h.id, name: h.domain || h.pageName, spendEur: Math.round(h.spendEur) })) } });
    for (const h of hits) {
      const r = await ResearchSuggestion.updateOne(
        { workspaceId, piece: h.piece },
        {
          $setOnInsert: {
            source: "radar", runId: id, tags: [radarTag(settings.filters), FOUND_BY_CLAUDE], method: methodOf.get(h.id) ?? "", countries: h.countries, adId: h.id, pageId: h.pageId, pageName: h.pageName, domain: h.domain, title: h.title, body: h.body,
            country: h.country, adStart: h.start, adStop: h.stop, reach: h.reach, days: h.days, perDay: h.perDay, versions: h.versions, spendEur: h.spendEur, formula: SPEND_FORMULA,
            readings: [{ at: now, reach: h.reach! }],
          },
        },
        { upsert: true },
      );
      out.found += r.upsertedCount;
    }
    const warning = await enrichSuggestions(workspaceId, { until: started + ENRICH_MS, paused: async () => (await loadPause(RADAR_ROUTINE)).paused });
    if (!searched) throw new Error([...problems][0] ?? "A pesquisa parou antes de começar.");
    if (searched < total || problems.size) {
      status = "incompleta";
      out.error = [...problems][0] ?? "O tempo acabou. A próxima pesquisa começa pelo que ficou por ver.";
    }
    if (warning) out.error = [out.error, warning].filter(Boolean).join(" ");
  } catch (e) {
    status = "falhou";
    out.failed = true;
    out.error = e instanceof Error ? e.message.slice(0, 300) : "Erro inesperado.";
  }
  await ResearchRun.updateOne({ _id: id }, { $set: { running: false, status, searched, targets: total, adsRead, found: out.found, error: out.error, finishedAt: new Date() } });
  return out;
}

/** Segunda e quinta: uma pesquisa completa em cada espaço de trabalho com o radar ligado. */
export async function runScheduledRadar(): Promise<{ found: number; failed: number; errors: string[] }> {
  await connectToDatabase();
  const out = { found: 0, failed: 0, errors: [] as string[] };
  for (const s of await RadarSettings.find({ enabled: true }).select("workspaceId").lean()) {
    const r = await reserveRun({ workspaceId: s.workspaceId, trigger: "horario", scope: { kind: "tudo", value: "" } });
    if (!r.ok) {
      out.failed++;
      out.errors.push(r.error);
      continue;
    }
    const done = await executeRun(r.id);
    out.found += done.found;
    if (done.failed) {
      out.failed++;
      out.errors.push(done.error);
    }
  }
  return out;
}
