import "server-only";
import mongoose from "mongoose";
import type { CurrentUser } from "@/lib/auth";
import { safeImageName, uploadImageToStore } from "@/lib/collection-build/assets";
import { MAX_CHOSEN } from "@/lib/collection-build/constants";
import { newSourceLink } from "@/lib/collection-build/service";
import { tagSchema } from "@/lib/collection-build/tag";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { suggestionSeal } from "@/lib/collection-flow/seal";
import { connectToDatabase } from "@/lib/db";
import { adLibraryUrl, countryCode, linkKind, methodLabel, ruleChecks, tokenWarning, type RadarFilters, type RadarMethod, type RuleCheck } from "@/lib/radar/core";
import { OPEN_STATUSES, approvalProblem, imageWarning, rejectProblem, type ApproveMode } from "@/lib/radar/decision-core";
import { loadApproved, type ApprovedView } from "@/lib/radar/approved";
import { fillThumbs } from "@/lib/radar/thumbs";
import { sizedImage } from "@/lib/collection-build/creatives";
import { materialReady } from "@/lib/radar/enrich";
import { loadRadarSettings, radarReady } from "@/lib/radar/run";
import { canAccessStore } from "@/lib/store-access";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { RadarImage } from "@/models/RadarImage";
import { ResearchItem } from "@/models/ResearchItem";
import { ResearchRun } from "@/models/ResearchRun";
import { ResearchSuggestion } from "@/models/ResearchSuggestion";
import { Store } from "@/models/Store";

export type SuggestionView = {
  id: string; source: string; tags: string[]; title: string; body: string; pageName: string; domain: string; country: string; adUrl: string | null;
  spendEur: number | null; reach: number | null; perDay: number; days: number; versions: number;
  method: string; countries: string[]; visits: number | null;
  check: { status: string; note: string }; storeId: string; storeLink: string; kind: string; imageUrl: string; imageWarning: string | null; hasImage: boolean;
  /** A imagem veio do anúncio e ainda não está em nenhuma loja. */
  autoImage: boolean; autoLink: boolean; autoNote: string;
  saved: boolean; rules: RuleCheck[];
};
export type RunView = { id: string; running: boolean; status: string; found: number; searched: number; targets: number; error: string; at: string; by: string; trigger: string; label: string; leftOut: { url: string; name: string; spendEur: number }[]; leftOutTotal: number };
export type RadarView = {
  canApprove: boolean; ready: boolean; autoMaterial: boolean; isOwner: boolean; warning: string | null;
  settings: { enabled: boolean; countries: string[]; cpmEur: number; ignored: string[]; filters: RadarFilters; methods: RadarMethod[]; limit: number; onlyClothes: boolean };
  suggestions: SuggestionView[]; saved: SuggestionView[]; approved: ApprovedView[]; lastRun: RunView | null;
  stores: { id: string; name: string }[]; builds: { id: string; label: string; storeId: string }[];
};

export async function loadRadar(user: CurrentUser): Promise<RadarView> {
  await connectToDatabase();
  const workspaceId = new mongoose.Types.ObjectId(user.workspaceId);
  const [approved, settings, waiting, kept, run, stores, builds] = await Promise.all([
    loadApproved(user),
    loadRadarSettings(workspaceId),
    ResearchSuggestion.find({ workspaceId, status: "por_aprovar" }).sort({ spendEur: -1, createdAt: -1 }).limit(100).lean(),
    ResearchSuggestion.find({ workspaceId, status: "guardada" }).sort({ spendEur: -1, createdAt: -1 }).limit(100).lean(),
    ResearchRun.findOne({ workspaceId }).sort({ startedAt: -1 }).lean(),
    Store.find({ workspaceId, platform: "shopify", deletedAt: null, status: { $ne: "archived" } }).select("name").sort({ name: 1 }).lean(),
    CollectionBuild.find({ workspaceId, approvalFlow: true, publishedAt: null, appliedAt: null, creativesOkAt: null, deletedAt: null }).select("tag title storeId").sort({ createdAt: -1 }).limit(50).lean(),
  ]);
  const mine = stores.filter((s) => canApprove(user, String(s._id)));
  const ids = new Set(mine.map((s) => String(s._id)));
  const isAuto = (r: (typeof waiting)[number]) => !r.image?.fileId && Boolean(r.auto?.image);
  const thumbs = await fillThumbs(workspaceId, [...waiting, ...kept].filter((r) => isAuto(r) && !r.auto?.thumb).map((r) => r._id)).catch(() => new Map<string, string>());
  const toView = (r: (typeof waiting)[number]): SuggestionView => {
    const image = r.image?.fileId ? r.image : (r.auto?.image ?? null);
    const autoImage = isAuto(r);
    return {
      id: String(r._id), source: r.source, tags: r.tags, title: r.title ?? "", body: r.body ?? "", pageName: r.pageName ?? "", domain: r.domain ?? "", country: countryCode(r.country ?? "") ?? r.country ?? "",
      adUrl: r.adId ? adLibraryUrl(r.adId) : null, spendEur: r.spendEur ?? null, reach: r.reach ?? null, perDay: r.perDay ?? 0, days: r.days ?? 0, versions: r.versions ?? 1,
      method: methodLabel(r.method ?? ""), countries: r.countries ?? [], visits: r.visits ?? null,
      check: { status: r.check?.status ?? "por_conferir", note: r.check?.note ?? "" }, storeId: r.storeId ? String(r.storeId) : "", storeLink: r.storeLink ?? "", kind: r.kind ?? "",
      imageUrl: autoImage ? r.auto?.thumb || thumbs.get(String(r._id)) || `/api/radar/suggestions/${String(r._id)}/image` : sizedImage(r.image?.url ?? "", 256), hasImage: Boolean(r.image?.fileId), autoImage, autoLink: Boolean(r.auto?.link),
      autoNote: r.auto?.note ?? "", imageWarning: imageWarning(image ? { width: image.width ?? 0, height: image.height ?? 0 } : null),
      saved: r.status === "guardada",
      rules: ruleChecks({ source: r.source, method: r.method ?? "", spendEur: r.spendEur ?? null, reach: r.reach ?? null, perDay: r.perDay ?? 0, days: r.days ?? 0, versions: r.versions ?? 1, countries: r.countries ?? [], visits: r.visits ?? null }, settings.filters),
    };
  };
  return {
    canApprove: canApprove(user),
    isOwner: user.role === "owner",
    ready: radarReady(),
    autoMaterial: materialReady(),
    warning: tokenWarning(settings.tokenExpiresAt, new Date()),
    settings: { enabled: settings.enabled, countries: settings.countries, cpmEur: settings.cpmEur, ignored: settings.ignored, filters: settings.filters, methods: settings.methods, limit: settings.limit, onlyClothes: settings.onlyClothes },
    suggestions: waiting.map(toView),
    saved: kept.map(toView),
    approved,
    lastRun: run
      ? { id: String(run._id), running: run.running && Date.now() - run.startedAt.getTime() < 10 * 60_000, status: run.status, found: run.found, searched: run.searched, targets: run.targets, error: run.error ?? "", at: run.startedAt.toISOString(), by: run.requestedByName ?? "", trigger: run.trigger, label: run.scope?.label ?? "",
          leftOut: (run.leftOut ?? []).map((x) => ({ url: adLibraryUrl(x.adId ?? ""), name: x.name ?? "", spendEur: x.spendEur ?? 0 })), leftOutTotal: run.leftOutTotal ?? 0 }
      : null,
    stores: mine.map((s) => ({ id: String(s._id), name: s.name })),
    builds: builds.filter((b) => ids.has(String(b.storeId))).map((b) => ({ id: String(b._id), label: `${b.tag} · ${b.title}`, storeId: String(b.storeId) })),
  };
}

const openFilter = (user: CurrentUser, id: string) => {
  if (!mongoose.isValidObjectId(id)) throw new Error("Sugestão não encontrada.");
  return { _id: new mongoose.Types.ObjectId(id), workspaceId: new mongoose.Types.ObjectId(user.workspaceId), status: { $in: OPEN_STATUSES } };
};

/** Junta a imagem que a pessoa guardou do anúncio. Fica nos Ficheiros da loja escolhida. */
export async function attachImage(user: CurrentUser, id: string, storeId: string, file: { bytes: Buffer; name: string; type: string }): Promise<void> {
  if (!canApprove(user, storeId) || !canAccessStore(user.storeAccess, storeId)) throw new Error(NO_APPROVAL);
  await connectToDatabase();
  const filter = openFilter(user, id);
  if (!(await ResearchSuggestion.exists(filter))) throw new Error("Esta sugestão já foi decidida.");
  const store = await Store.findOne({ _id: storeId, workspaceId: user.workspaceId, deletedAt: null }).lean();
  if (!store) throw new Error("Loja não encontrada.");
  const name = safeImageName(`radar-${id.slice(-6)}-${file.name}`, `radar-${id.slice(-6)}`);
  const up = await uploadImageToStore(store as never, { bytes: file.bytes, filename: name, contentType: file.type });
  const r = await ResearchSuggestion.updateOne(filter, { $set: { storeId: store._id, image: { ...up, size: file.bytes.length, contentType: file.type, name } } });
  if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida.");
}

/** A imagem que veio sozinha do anúncio, para se ver antes de decidir. */
export async function loadAutoImage(user: CurrentUser, id: string): Promise<{ bytes: Buffer; contentType: string } | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  await connectToDatabase();
  const r = await RadarImage.findOne({ suggestionId: id, workspaceId: user.workspaceId }).select("bytes contentType");
  return r ? { bytes: Buffer.from(r.bytes), contentType: r.contentType } : null;
}

const dropAutoImage = (id: string) => RadarImage.deleteOne({ suggestionId: id }).then(() => undefined, () => undefined);

export async function setStoreLink(user: CurrentUser, id: string, link: string): Promise<void> {
  if (!canApprove(user)) throw new Error(NO_APPROVAL);
  const url = link.trim();
  const kind = linkKind(url);
  if (url.length > 2000 || (url && !kind)) throw new Error("A ligação tem de ser de uma coleção, de um produto ou de uma página da loja.");
  await connectToDatabase();
  const r = await ResearchSuggestion.updateOne(openFilter(user, id), { $set: { storeLink: url, kind: kind ?? "", "auto.link": false } });
  if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida.");
}

/** Guardar para outra altura, ou voltar a pôr por aprovar. Não é uma decisão: a imagem e a ligação ficam como estão. */
export async function keepSuggestion(user: CurrentUser, id: string, keep: boolean): Promise<void> {
  if (!canApprove(user)) throw new Error(NO_APPROVAL);
  await connectToDatabase();
  const r = await ResearchSuggestion.updateOne(openFilter(user, id), { $set: { status: keep ? "guardada" : "por_aprovar" } });
  if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida.");
}

export async function rejectSuggestion(user: CurrentUser, id: string, reason: string, note: string): Promise<void> {
  if (!canApprove(user)) throw new Error(NO_APPROVAL);
  const bad = rejectProblem(reason, note);
  if (bad) throw new Error(bad);
  await connectToDatabase();
  const r = await ResearchSuggestion.updateOne(openFilter(user, id), {
    $set: { status: "rejeitada", decision: { mode: "rejeitar", reason, note: note.trim().slice(0, 500), at: new Date(), by: user.id, byName: user.name } },
  });
  if (!r.matchedCount) throw new Error("Esta sugestão já foi decidida.");
  await dropAutoImage(id);
}

export type Destination = { buildId: string } | { tag: string; title: string };

/** O sim: cria a Montagem (ou junta-se a uma do mesmo fluxo), leva a imagem e põe a peça na Pesquisa PR. */
export async function approveSuggestion(user: CurrentUser, id: string, mode: ApproveMode, confirmed: boolean, to: Destination, chosenStore = ""): Promise<{ buildId: string }> {
  await connectToDatabase();
  const filter = openFilter(user, id);
  let s = await ResearchSuggestion.findOne(filter).lean();
  if (!s) throw new Error("Esta sugestão já foi decidida.");
  if (!s.image && s.auto?.image) {
    // Tudo o resto confere-se antes de a imagem ir para os Ficheiros da loja.
    const early = approvalProblem({ storeLink: s.storeLink ?? "", image: { width: s.auto.image.width ?? 0, height: s.auto.image.height ?? 0 } }, mode, confirmed);
    if (early) throw new Error(early);
    if (!mongoose.isValidObjectId(chosenStore)) throw new Error("Escolha a loja.");
    const auto = await loadAutoImage(user, id);
    if (!auto) throw new Error("A imagem do anúncio já não está guardada. Junte-a à mão.");
    await attachImage(user, id, chosenStore, { bytes: auto.bytes, name: "anuncio.jpg", type: auto.contentType });
    s = await ResearchSuggestion.findOne(filter).lean();
    if (!s) throw new Error("Esta sugestão já foi decidida.");
  }
  const storeId = s.storeId ? String(s.storeId) : "";
  const bad = approvalProblem({ storeLink: s.storeLink ?? "", image: s.image ? { width: s.image.width ?? 0, height: s.image.height ?? 0 } : null }, mode, confirmed);
  if (bad) throw new Error(bad);
  if (!canApprove(user, storeId)) throw new Error(NO_APPROVAL);
  const store = new mongoose.Types.ObjectId(storeId);
  const image = s.image!;
  const file = { fileId: image.fileId ?? "", url: image.url ?? "", width: image.width ?? 0, height: image.height ?? 0, size: image.size ?? 0, contentType: image.contentType ?? "image/jpeg", originalName: image.name ?? "" };

  const fresh = "buildId" in to ? null : { tag: tagSchema.parse(to.tag), title: to.title.trim().slice(0, 120) };
  if (fresh && !fresh.title) throw new Error("Escreva o nome da coleção.");
  const open = { workspaceId: s.workspaceId, storeId: store, approvalFlow: true, publishedAt: null, appliedAt: null, creativesOkAt: null, deletedAt: null };
  if ("buildId" in to && !(mongoose.isValidObjectId(to.buildId) && (await CollectionBuild.exists({ _id: to.buildId, ...open })))) throw new Error("Essa coleção já não aceita mais peças.");
  if ("buildId" in to && mode === "tal_como_esta" && (await CollectionBuildAsset.countDocuments({ buildId: to.buildId, kind: "creative", state: "chosen", deletedAt: null })) >= MAX_CHOSEN) {
    throw new Error(`Essa coleção já tem ${MAX_CHOSEN} criativos escolhidos.`);
  }

  // Fica reservada antes de criar o resto: dois cliques não criam duas pastas.
  const at = new Date();
  const seal = suggestionSeal({ id, storeId, storeLink: s.storeLink!, fileId: file.fileId, mode, at, by: user.id });
  const claimed = await ResearchSuggestion.updateOne(
    { ...filter, storeLink: s.storeLink, "image.fileId": file.fileId },
    { $set: { status: "aprovada", decision: { mode, at, by: user.id, byName: user.name }, seal } },
  );
  if (!claimed.modifiedCount) throw new Error("A sugestão mudou entretanto. Veja-a outra vez.");

  const session = await mongoose.startSession();
  try {
    let buildId = "";
    await session.withTransaction(async () => {
      // Uma página não tem produtos para ler: só coleções e produtos entram como origem.
      const links = s.kind === "page" ? [] : [newSourceLink(s.storeLink!)];
      if (fresh) {
        const [doc] = await CollectionBuild.create([{ workspaceId: s.workspaceId, ...fresh, storeId: store, sources: links, approvalFlow: true, flowTags: s.tags, importStoresChosen: true, importStoreIds: [], createdBy: user.id }], { session });
        buildId = String(doc._id);
      } else {
        buildId = (to as { buildId: string }).buildId;
        const r = await CollectionBuild.updateOne({ _id: buildId, ...open }, { $push: { sources: { $each: links } }, $addToSet: { flowTags: { $each: s.tags } } }, { session });
        if (!r.matchedCount) throw new Error("Essa coleção já não aceita mais peças.");
      }
      const position = await CollectionBuildAsset.countDocuments({ buildId }).session(session);
      await CollectionBuildAsset.create(
        [{
          workspaceId: s.workspaceId, buildId, kind: mode === "refazer" ? "reference" : "creative", state: mode === "refazer" ? "candidate" : "chosen", tags: s.tags, suggestionId: s._id,
          ...file,
          note: mode === "refazer" ? "Anúncio de referência, para refazer." : "", position,
        }],
        { session },
      );
      await ResearchItem.create(
        [{
          workspaceId: s.workspaceId, kind: s.kind === "product" ? "product" : "collection", name: (s.title || fresh?.title || s.pageName || "Sem nome").slice(0, 200), reach: s.reach, activeDays: s.days || null,
          fbAdLink: s.adId ? adLibraryUrl(s.adId) : "", storeLink: s.storeLink ?? "", market: s.country ?? "", researchedAt: at, status: "shortlist", tags: s.tags, suggestionId: s._id, buildId, createdBy: user.id,
        }],
        { session },
      );
      await ResearchSuggestion.updateOne({ _id: s._id }, { $set: { buildId } }, { session });
    });
    await dropAutoImage(id);
    return { buildId };
  } catch (e) {
    // Nada foi criado: a sugestão volta a esperar.
    await ResearchSuggestion.updateOne({ _id: s._id, buildId: null, seal }, { $set: { status: s.status, decision: null, seal: "" } });
    throw e;
  } finally {
    await session.endSession();
  }
}
