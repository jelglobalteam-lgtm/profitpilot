import "server-only";
import mongoose from "mongoose";
import { after } from "next/server";
import { AGENT_TOOLS, SCOPE_ROUTINE, callProblem } from "@/lib/agents/core";
import type { Agent } from "@/lib/agents/keys";
import { loadPause } from "@/lib/automation-pause";
import { pauseNotice } from "@/lib/automation-pause-core";
import { connectToDatabase } from "@/lib/db";
import { MIN_REVENUE, isFresh } from "@/lib/collection-flow/best-sellers-core";
import { agentDeliver, agentFinish, claimJob } from "@/lib/collection-flow/jobs";
import { pendingImportCopies, saveImportCopies } from "@/lib/collection-build/direct-import";
import { runImportInBackground } from "@/lib/collection-build/import-runner";
import { cleanTexts, textProblems } from "@/lib/collection-flow/agency-core";
import { resultOf } from "@/lib/collection-flow/results";
import { CHECKPOINTS, MISSING, isCheckpoint, type Checkpoint } from "@/lib/collection-flow/results-core";
import { readPublication } from "@/lib/collection-flow/publish";
import { unsafeHtml } from "@/lib/collection-flow/publish-core";
import { ASSISTANT_METHODS, METHOD_RULES, FILTER_KEYS, RADAR_FILTERS, adLibraryUrl, countryCode, foundBy, isAssistantMethod, linkKind, methodLabel, needsVisits } from "@/lib/radar/core";
import { OPEN_STATUSES, REJECT_REASONS, type RejectReason } from "@/lib/radar/decision-core";
import { detailImage, pendingDetails, saveDetail } from "@/lib/page-details/service";
import { loadRadarSettings } from "@/lib/radar/run";
import { AgencyPackage, type AgencyPackageDoc } from "@/models/AgencyPackage";
import { AgentJob } from "@/models/AgentJob";
import { BuildPiece } from "@/models/BuildPiece";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { CompetitorStore } from "@/models/CompetitorStore";
import { ResearchKeyword } from "@/models/ResearchKeyword";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";

type Args = Record<string, unknown>;
type Handler = (agent: Agent, args: Args) => Promise<unknown>;
const text = (v: unknown, max: number) => String(v ?? "").trim().slice(0, max);

const amount = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
function httpsLink(v: unknown): string | null {
  try {
    const u = new URL(text(v, 2000));
    return u.protocol === "https:" && !u.username && u.hostname.includes(".") ? u.toString() : null;
  } catch {
    return null;
  }
}
const hostOf = (v: string) => (v ? new URL(v).hostname.toLowerCase().replace(/^www\./, "") : "");

/** Endereço sem parâmetros nem barra final: a mesma peça partilhada com outro «utm» é a mesma peça. */
function cleanLink(v: string): string {
  const u = new URL(v);
  return `https://${u.hostname.toLowerCase().replace(/^www\./, "")}${u.pathname.replace(/\/+$/, "").toLowerCase()}`;
}

function resultFor(p: AgencyPackageDoc, days: Checkpoint) {
  const r = resultOf(p, days);
  return r && { days, from: r.from, to: r.to, units: r.units, revenue: r.revenue, spend: r.spend, profit: r.profit, roas: r.roas, currency: r.currency, missing: r.missing.map((m) => MISSING[m]) };
}

const HANDLERS: Record<string, Handler> = {
  async research_context(agent) {
    const { workspaceId } = agent;
    const [settings, keywords, competitors, decided, launched] = await Promise.all([
      loadRadarSettings(workspaceId),
      ResearchKeyword.find({ workspaceId, deletedAt: null }).select("text country").limit(200).lean(),
      CompetitorStore.find({ workspaceId, deletedAt: null, status: { $ne: "discarded" } }).select("name competitorLink country dataAt monthlyVisits").limit(200).lean(),
      ResearchSuggestion.find({ workspaceId, status: { $nin: OPEN_STATUSES } }).sort({ updatedAt: -1 }).limit(50).select("title domain status decision tags method").lean(),
      AgencyPackage.find({ workspaceId, conclusion: { $ne: null } }).sort({ "conclusion.at": -1 }).limit(20).lean(),
    ]);
    return {
      countries: settings.countries,
      ignored: settings.ignored,
      filters: FILTER_KEYS.flatMap((k) => (settings.filters[k] ? [{ key: k, meaning: RADAR_FILTERS[k].label, value: settings.filters[k], unit: RADAR_FILTERS[k].unit }] : [])),
      only_clothes: settings.onlyClothes,
      // Os da Meta faz a app sozinha: aqui vão só para se saber o que já está coberto.
      methods: { app: settings.methods.map(methodLabel), assistant: ASSISTANT_METHODS, rules: METHOD_RULES },
      keywords: keywords.map((k) => ({ text: k.text, country: k.country ?? "" })),
      competitors: competitors.map((c) => ({ id: String(c._id), name: c.name, link: c.competitorLink, country: c.country ?? "", visits_month: c.monthlyVisits ?? null, fresh_data: isFresh(c.dataAt, new Date()) })),
      results: launched.map((p) => ({ collection: p.title, countries: p.countries, conclusion: p.conclusion?.text ?? "", numbers: isCheckpoint(p.conclusion?.days) ? resultFor(p, p.conclusion.days) : null })),
      decisions: decided.map((d) => ({
        title: d.title, domain: d.domain, result: d.status, tags: d.tags, method: methodLabel(d.method ?? ""),
        reason: d.status === "rejeitada" ? [REJECT_REASONS[d.decision?.reason as RejectReason], d.decision?.note].filter(Boolean).join(": ") : "",
      })),
    };
  },

  async suggestion_propose(agent, a) {
    const link = text(a.store_link, 2000);
    const kind = linkKind(link);
    if (!kind || kind === "page") throw new Error("A ligação tem de ser de uma coleção ou de um produto.");
    const clean = cleanLink(link);
    const domain = new URL(clean).hostname;
    if (!isAssistantMethod(a.method)) throw new Error(`O método tem de ser um destes: ${Object.keys(ASSISTANT_METHODS).join(", ")}.`);
    const visits = amount(a.visits_month);
    const { ignored, filters } = await loadRadarSettings(agent.workspaceId);
    if (needsVisits(a.method) && filters.minVisits) {
      if (visits == null) throw new Error("Falta visits_month: neste método a loja avalia-se pelas visitas. Sem o número, não sugerir.");
      if (visits < filters.minVisits) throw new Error(`A loja tem menos de ${filters.minVisits} visitas por mês, o mínimo escolhido na app.`);
    }
    const countries = [...new Set((Array.isArray(a.countries) ? a.countries : []).map((c) => countryCode(text(c, 40)) ?? text(c, 40).toUpperCase()).filter(Boolean))].slice(0, 27);
    if (ignored.some((i) => domain === i || domain.endsWith(`.${i}`))) throw new Error("Essa loja está na lista «Ignorar».");
    const r = await ResearchSuggestion.updateOne(
      { workspaceId: agent.workspaceId, piece: `loja|${clean}` },
      { $setOnInsert: { source: "concorrente", tags: [foundBy(agent.assistant)], title: text(a.title, 300), body: text(a.reason, 1000), country: text(a.country, 40), domain, pageName: domain, storeLink: link, kind, method: a.method, countries, visits: visits == null ? null : Math.round(visits) } },
      { upsert: true },
    );
    return r.upsertedCount ? { ok: true, message: "Ficou por aprovar." } : { ok: false, message: "Esta peça já tinha sido sugerida." };
  },

  async suggestions_pending(agent) {
    const rows = await ResearchSuggestion.find({ workspaceId: agent.workspaceId, status: "por_aprovar", "check.status": "por_conferir" }).sort({ spendEur: -1 }).limit(30).lean();
    return rows.map((s) => ({
      id: String(s._id), title: s.title, text: s.body, page: s.pageName, domain: s.domain, country: s.country, estimated_spend_eur: s.spendEur, days: s.days,
      method: methodLabel(s.method ?? ""), ...(s.method === "estacao_oposta" ? { rule: METHOD_RULES.estacao_oposta } : {}),
      ad: s.adId ? adLibraryUrl(s.adId) : null, store_link: s.storeLink || null, image: s.image?.url || s.auto?.image?.sourceUrl || null,
    }));
  },

  async suggestion_check(agent, a) {
    if (a.result !== "passa" && a.result !== "rever") throw new Error("O resultado é «passa» ou «rever».");
    const note = text(a.note, 500);
    if (a.result === "rever" && !note) throw new Error("Escreva o que é preciso rever.");
    const id = String(a.id);
    if (!mongoose.isValidObjectId(id)) throw new Error("Sugestão não encontrada.");
    const r = await ResearchSuggestion.updateOne({ _id: id, workspaceId: agent.workspaceId, status: { $in: OPEN_STATUSES } }, { $set: { check: { status: a.result, note, at: new Date() } } });
    if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida ou não existe.");
    return { ok: true };
  },

  async competitor_save(agent, a) {
    const link = httpsLink(a.link);
    if (!link) throw new Error("O endereço da loja não é válido.");
    const host = hostOf(link);
    const revenue = amount(a.revenue_eur_month);
    const visits = amount(a.visits_month);
    const items = (Array.isArray(a.best_sellers) ? a.best_sellers : []).slice(0, 20).flatMap((x: Args) => {
      const url = httpsLink(x?.link);
      // Só produtos da própria loja: o resto não são os mais vendidos dela.
      return url && linkKind(url) === "product" && hostOf(url) === host ? [{ title: text(x.title, 200), link: url, imageUrl: httpsLink(x.image) ?? "", price: amount(x.price) ?? 0, brand: x.brand === true }] : [];
    });
    const stores = await CompetitorStore.find({ workspaceId: agent.workspaceId, deletedAt: null }).select("competitorLink").lean();
    const known = stores.find((s) => hostOf(httpsLink(s.competitorLink) ?? httpsLink(`https://${s.competitorLink}`) ?? "") === host);
    const data = { ...(revenue != null ? { revenueMonthly: revenue } : {}), ...(visits != null ? { monthlyVisits: Math.round(visits) } : {}), ...(items.length ? { bestSellerItems: items } : {}), dataAt: new Date(), dataBy: agent.assistant };
    if (known) {
      await CompetitorStore.updateOne({ _id: known._id }, { $set: data });
      return { ok: true, message: `Atualizado, com ${items.length} mais vendidos.` };
    }
    const { filters } = await loadRadarSettings(agent.workspaceId);
    const worthTracking = Boolean(filters.minTrackVisits && visits != null && visits >= filters.minTrackVisits);
    if ((revenue ?? 0) < MIN_REVENUE && !worthTracking) throw new Error(`Uma loja nova tem de faturar pelo menos 100 mil euros por mês${filters.minTrackVisits ? ` ou ter ${filters.minTrackVisits} visitas por mês` : ""}.`);
    await CompetitorStore.create({ workspaceId: agent.workspaceId, name: text(a.name, 120), competitorLink: link, country: text(a.country, 40), status: "to_analyze", tags: [foundBy(agent.assistant)], ...data });
    return { ok: true, message: `Concorrente novo, com ${items.length} mais vendidos.` };
  },

  async creatives_pending(agent) {
    const rows = await CollectionBuildAsset.find({ workspaceId: agent.workspaceId, kind: "creative", check: "por_conferir", state: { $ne: "discarded" }, deletedAt: null }).sort({ createdAt: 1 }).limit(20).lean();
    const jobs = await AgentJob.find({ _id: { $in: rows.flatMap((r) => (r.jobId ? [r.jobId] : [])) } }).select("pieceIds").lean();
    const pieces = await BuildPiece.find({ _id: { $in: jobs.flatMap((j) => j.pieceIds) } }).select("title photos").lean();
    return rows.map((r) => {
      const ids = new Set((jobs.find((j) => String(j._id) === String(r.jobId))?.pieceIds ?? []).map(String));
      return { id: String(r._id), image: r.url || null, pieces: pieces.filter((p) => ids.has(String(p._id))).map((p) => ({ title: p.title, photos: p.photos.map((f) => f.url).filter(Boolean) })) };
    });
  },

  async creative_check(agent, a) {
    if (a.result !== "passa" && a.result !== "rever") throw new Error("O resultado é «passa» ou «rever».");
    const note = text(a.note, 500);
    if (a.result === "rever" && !note) throw new Error("Escreva o que está diferente.");
    const id = String(a.id);
    const r = mongoose.isValidObjectId(id) ? await CollectionBuildAsset.updateOne({ _id: id, workspaceId: agent.workspaceId, kind: "creative", check: { $in: ["por_conferir", "passa", "rever"] }, deletedAt: null }, { $set: { check: a.result, checkNote: note } }) : null;
    if (!r?.matchedCount) throw new Error("Imagem não encontrada.");
    return { ok: true };
  },

  async pieces_to_quote(agent) {
    const rows = await BuildPiece.find({ workspaceId: agent.workspaceId, "quote.status": { $in: ["por_pedir", "pedida"] } }).sort({ createdAt: 1 }).limit(50).lean();
    return rows.map((p) => ({ piece_id: String(p._id), title: p.title, link: p.link, image: p.imageUrl, status: p.quote?.status, offered_cost_eur: p.quote?.offeredEur ?? null, note: p.quote?.note ?? "" }));
  },

  async quote_record(agent, a) {
    const id = String(a.piece_id);
    const offered = amount(a.offered_cost_eur);
    const r = mongoose.isValidObjectId(id)
      ? await BuildPiece.updateOne(
          { _id: id, workspaceId: agent.workspaceId, "quote.status": { $in: ["por_pedir", "pedida"] } },
          { $set: { "quote.status": "pedida", "quote.requestedAt": new Date(), ...(offered ? { "quote.offeredEur": offered } : {}), ...(a.note ? { "quote.note": text(a.note, 500) } : {}) } },
        )
      : null;
    if (!r?.matchedCount) throw new Error("Peça não encontrada ou já decidida.");
    return { ok: true };
  },

  async drafts_pending(agent) {
    const rows = await CollectionBuild.find({ workspaceId: agent.workspaceId, approvalFlow: true, publication: null, importedAt: { $ne: null }, deletedAt: null }).sort({ importedAt: 1 }).limit(20).lean();
    const out: unknown[] = [];
    for (const b of rows) {
      if (out.length === 3) break;
      const r = await readPublication(b).catch(() => null);
      if (!r || (b.draftCheck as { digest?: string } | null)?.digest === r.digest) continue;
      out.push({
        id: String(b._id), version: r.digest, collection: r.content.collection?.title ?? "", currency: r.rules.currency, problems: r.problems,
        // Os custos ficam de fora: para conferir a página não fazem falta.
        products: r.content.products.map((p) => ({ title: p.title, description_html: p.descriptionHtml, type: p.productType, seo_title: p.seoTitle, seo_description: p.seoDescription, options: p.options, variants: p.variants.map((v) => ({ title: v.title, price: v.price, compare_at: v.compareAt })), photos: p.media.length, image: r.extra[p.id]?.image ?? "" })),
      });
    }
    return out;
  },

  async draft_check(agent, a) {
    if (a.result !== "passa" && a.result !== "rever") throw new Error("O resultado é «passa» ou «rever».");
    const note = text(a.note, 1000);
    if (a.result === "rever" && !note) throw new Error("Escreva o que está errado.");
    if (!/^[a-f0-9]{64}$/.test(String(a.version))) throw new Error("O campo version vem de drafts_pending.");
    const id = String(a.id);
    const r = mongoose.isValidObjectId(id)
      ? await CollectionBuild.updateOne({ _id: id, workspaceId: agent.workspaceId, approvalFlow: true, publication: null, deletedAt: null }, { $set: { draftCheck: { result: a.result, note, digest: a.version, at: new Date() } } })
      : null;
    if (!r?.matchedCount) throw new Error("Coleção não encontrada ou já aprovada.");
    return { ok: true };
  },

  texts_pending: (agent) => pendingImportCopies(undefined, 6, { workspaceId: agent.workspaceId, approvalFlow: true }),

  async texts_save(agent, a) {
    const id = String(a.build_id);
    if (!mongoose.isValidObjectId(id)) throw new Error("Coleção não encontrada.");
    const products = Array.isArray(a.products) ? (a.products as Parameters<typeof saveImportCopies>[1]) : [];
    const unsafe = products.some((p) => Object.values(p?.stores ?? {}).some((c) => unsafeHtml(String(c?.descriptionHtml ?? ""))));
    if (unsafe) throw new Error("As descrições só podem ter texto e formatação simples.");
    const titles = a.collection_titles && typeof a.collection_titles === "object" ? (a.collection_titles as Record<string, string>) : undefined;
    const r = await saveImportCopies(id, products, titles, { workspaceId: agent.workspaceId, approvalFlow: true });
    if (!r.remaining) after(() => runImportInBackground(id).then(() => undefined));
    return { saved: r.saved, remaining: r.remaining, errors: r.errors };
  },

  async ad_texts_pending(agent) {
    const rows = await CollectionBuild.find({ workspaceId: agent.workspaceId, approvalFlow: true, "publication.status": "publicada", adTexts: null, deletedAt: null }).sort({ publishedAt: 1 }).limit(5).select("title plan publication importStoreInfo storeId").lean();
    return rows.map((b) => ({
      build_id: String(b._id), collection: b.title, page: b.publication?.pageUrl ?? "", locale: ((b.importStoreInfo ?? {}) as Record<string, { locale?: string }>)[String(b.storeId)]?.locale ?? "", products: b.plan.map((p) => p.title),
    }));
  },

  async ad_texts_save(agent, a) {
    const t = cleanTexts(a.headlines, a.descriptions);
    const bad = textProblems(t);
    if (bad.length) throw new Error(bad.join(" "));
    const id = String(a.build_id);
    const r = mongoose.isValidObjectId(id) ? await CollectionBuild.updateOne({ _id: id, workspaceId: agent.workspaceId, approvalFlow: true, "publication.status": "publicada", deletedAt: null }, { $set: { adTexts: { ...t, at: new Date() } } }) : null;
    if (!r?.matchedCount) throw new Error("Coleção não encontrada ou por publicar.");
    return { ok: true };
  },

  async results_pending(agent) {
    const rows = await AgencyPackage.find({ workspaceId: agent.workspaceId, results: { $ne: null } }).sort({ liveAt: -1 }).limit(50).lean();
    return rows.flatMap((p) =>
      CHECKPOINTS.filter((d) => resultOf(p, d)?.final && (p.conclusion?.days ?? 0) < d)
        .slice(-1)
        .map((d) => ({ package_id: String(p._id), collection: p.title, countries: p.countries, page: p.url, result: resultFor(p, d), before: d === 14 ? resultFor(p, 7) : null, previous_conclusion: p.conclusion?.text ?? "" })),
    );
  },

  async results_conclude(agent, a) {
    const id = String(a.package_id);
    const conclusion = text(a.conclusion, 600);
    if (!mongoose.isValidObjectId(id) || !isCheckpoint(a.days)) throw new Error("Falta o pacote ou o dia da medição (7 ou 14).");
    if (!conclusion) throw new Error("Falta a conclusão.");
    const r = await AgencyPackage.updateOne(
      { _id: id, workspaceId: agent.workspaceId, [`results.d${a.days}.final`]: true, $or: [{ conclusion: null }, { "conclusion.days": { $lte: a.days } }] },
      { $set: { conclusion: { days: a.days, text: conclusion, at: new Date() } } },
    );
    if (!r.matchedCount) throw new Error("Essa medição não existe ou já tem uma conclusão mais recente.");
    return { ok: true };
  },

  page_details_pending: (agent) => pendingDetails(agent),

  page_detail_image: (agent, a) => detailImage(agent, String(a.id)),

  page_detail_save: (agent, a) => saveDetail(agent, { id: String(a.id), html: String(a.html), css: String(a.css), note: text(a.note, 500) }),

  creative_job_next: (agent) => claimJob(agent),

  creative_deliver(agent, a) {
    const raw = String(a.image_base64).replace(/^data:[^,]*,/, "");
    if (raw.length > 1_500_000) throw new Error("A imagem tem mais de 1 MB.");
    return agentDeliver(agent, String(a.job_id), { bytes: Buffer.from(raw, "base64"), name: agent.assistant });
  },

  creative_job_finish: (agent, a) => agentFinish(agent, String(a.job_id), text(a.error, 500)),
};

export async function callAgentTool(agent: Agent, name: string, args: Args): Promise<unknown> {
  const bad = callProblem(agent.scopes, name, args);
  if (bad) throw new Error(bad);
  await connectToDatabase();
  const tool = AGENT_TOOLS.find((t) => t.name === name);
  if (tool?.writes) {
    const pause = await loadPause(SCOPE_ROUTINE[tool.scope]);
    if (pause.paused) throw new Error(pauseNotice(pause));
  }
  return HANDLERS[name](agent, args);
}
