import "server-only";

import type mongoose from "mongoose";

import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { WhatsAppBridge } from "@/models/WhatsAppBridge";
import { WhatsAppChat } from "@/models/WhatsAppChat";
import { WhatsAppMessage } from "@/models/WhatsAppMessage";
import { ensureCollectionBuildIndexes } from "@/lib/collection-build/indexes";
import { newSourceLink, refreshSources, sourceCollectionTitle } from "@/lib/collection-build/service";
import { importStep, type ImportItem } from "@/lib/collection-build/direct-import";
import { loadPause } from "@/lib/automation-pause";
import { buildImportPlan, buildImportReport } from "@/lib/collection-build/import-report";
import type { ImportPlan } from "@/lib/collection-build/import-checks";
import {
  IMPORT_GROUP_NAME,
  linksInText,
  nextTag,
  splitOwnLinks,
  tagInText,
} from "@/lib/collection-build/import-request";

/**
 * Importação sem o navegador: cria a montagem a partir de um link (da app,
 * do chat ou do grupo «Chefe JEL» do WhatsApp) e corre os passos no servidor.
 * Quando faltam textos, fica à espera do Claude (collection_import_pending/save)
 * e continua sozinha assim que os textos ficam completos.
 */

/** Tempo de uma corrida em segundo plano (o pedido pode durar até 300 s). */
const RUN_MS = 270_000;
/** Menos do que isto não chega para um produto em 4 lojas. */
const MIN_STEP_MS = 100_000;
/**
 * Lojas para onde se importa quando o pedido não diz quais: só as ativas
 * (decisão de 20/12/2026: a Essenza Vera, em pausa, fica de fora).
 * Para incluir lojas em pausa, acrescentar "paused".
 */
const DEFAULT_IMPORT_STATUSES = ["active"];

export type RunState = {
  until: string | null;
  startedAt: string;
  phase: string;
  more: boolean;
  total: number;
  done: number;
  awaiting: number;
  errors: number;
  message: string;
};

async function setRun(buildId: string, run: RunState) {
  await CollectionBuild.updateOne({ _id: buildId }, { $set: { importRun: run } });
}

/**
 * Corre a importação até acabar, até faltar texto ou até ao fim do tempo.
 * Só uma corrida de cada vez por montagem. Chamar dentro de `after()`.
 */
export async function runImportInBackground(buildId: string): Promise<RunState | null> {
  await connectToDatabase();
  // Com resumo por confirmar, não arranca (quem pediu ainda pode ajustar).
  const gate = await CollectionBuild.findOne({ _id: buildId, deletedAt: null }).select("importPlan importConfirmedAt").lean();
  if (!gate || (gate.importPlan && !gate.importConfirmedAt)) return null;
  const started = Date.now();
  const now = new Date();
  const lock = await CollectionBuild.findOneAndUpdate(
    {
      _id: buildId,
      deletedAt: null,
      $or: [{ importRun: null }, { "importRun.until": null }, { "importRun.until": { $lt: now.toISOString() } }],
    },
    {
      $set: {
        importRun: {
          until: new Date(started + RUN_MS + 25_000).toISOString(),
          startedAt: now.toISOString(),
          phase: "starting",
          more: true,
          total: 0,
          done: 0,
          awaiting: 0,
          errors: 0,
          message: "A começar…",
        } satisfies RunState,
      },
    },
    { returnDocument: "after" },
  ).lean();
  if (!lock) return null;
  const workspaceId = String(lock.workspaceId);
  const runId = `bg-${started}`;
  let state: RunState = lock.importRun as RunState;
  try {
    for (;;) {
      const left = RUN_MS - (Date.now() - started);
      if (left < MIN_STEP_MS) break;
      if ((await loadPause()).paused) {
        state = { ...state, more: true, message: "Parada a meio: os automatismos estão parados. Depois de os retomar nas Definições, continue a importação." };
        break;
      }
      const p = await importStep(buildId, workspaceId, runId, () => true, Math.min(170_000, left - 5_000));
      state = {
        ...state,
        phase: p.phase,
        more: p.more,
        total: p.total,
        done: p.done,
        awaiting: p.awaiting,
        errors: p.errors.length,
        message: p.message,
      };
      await setRun(buildId, state);
      // Com aprovação, quem confere os rascunhos é o ecrã «Publicar».
      if (p.phase === "finished" && lock.approvalFlow) break;
      if (p.phase === "finished") {
        await buildImportReport(buildId, { resetReview: true }).catch(async (e) => {
          state.message = `Importação concluída, mas o relatório falhou: ${e instanceof Error ? e.message : "erro"}.`;
        });
        break;
      }
      if (!p.more) break;
    }
  } catch (e) {
    state = { ...state, more: false, message: e instanceof Error ? e.message : "Erro ao importar." };
  }
  state = { ...state, until: null };
  await setRun(buildId, state);
  return state;
}

/* ------------------------------------------------------------------ */
/* Criar a montagem a partir de links                                  */
/* ------------------------------------------------------------------ */

export type WhatsAppOrigin = {
  kind: "whatsapp";
  chatJid: string;
  msgId: string;
  at: string;
  sender: string;
  text: string;
};

type StoreRow = { _id: mongoose.Types.ObjectId; name: string; workspaceId: unknown; shopDomain?: string | null; displayUrl?: string | null; status?: string };

async function shopifyStores(workspaceId?: string): Promise<StoreRow[]> {
  return (await Store.find({
    ...(workspaceId ? { workspaceId } : {}),
    platform: "shopify",
    deletedAt: null,
    status: { $ne: "archived" },
    credentials: { $exists: true, $ne: null },
  })
    .select("name workspaceId shopDomain displayUrl status")
    .lean()) as StoreRow[];
}

function pickStore(stores: StoreRow[], key: string): StoreRow | undefined {
  const k = key.trim().toLowerCase();
  if (!k) return undefined;
  return stores.find(
    (s) =>
      String(s._id) === key.trim() ||
      s.name.toLowerCase() === k ||
      (s.shopDomain ?? "").toLowerCase() === k ||
      (s.displayUrl ?? "").toLowerCase().replace(/^www\./, "") === k.replace(/^www\./, "") ||
      s.name.toLowerCase().startsWith(k),
  );
}

/** Loja base por defeito: a que tem mais montagens (hoje a RivaSylt). */
async function defaultBaseStore(stores: StoreRow[]): Promise<StoreRow | undefined> {
  const counts = await CollectionBuild.aggregate<{ _id: unknown; n: number }>([
    { $match: { deletedAt: null } },
    { $group: { _id: "$storeId", n: { $sum: 1 } } },
    { $sort: { n: -1 } },
  ]);
  for (const c of counts) {
    const s = stores.find((x) => String(x._id) === String(c._id) && x.status === "active");
    if (s) return s;
  }
  return stores.find((s) => s.status === "active") ?? stores[0];
}

export type StartInput = {
  urls: string[];
  tag?: string;
  baseStore?: string;
  /** Outras lojas (nomes, domínios ou IDs). Vazio = todas. */
  stores?: string[];
  origin?: WhatsAppOrigin | null;
};

export type StartResult = {
  buildId: string;
  tag: string;
  title: string;
  baseStore: string;
  otherStores: string[];
  products: number;
  linkErrors: string[];
  ignoredOwnLinks: string[];
  existed: boolean;
  /** Resumo do que vai ser feito (null se os links não tiverem produtos ou a montagem já existia). */
  plan: ImportPlan | null;
};

export async function startImportFromLinks(input: StartInput): Promise<StartResult> {
  await connectToDatabase();
  if (input.origin?.msgId) {
    const prev = await CollectionBuild.findOne({ "origin.msgId": input.origin.msgId, deletedAt: null }).lean();
    if (prev) {
      return {
        buildId: String(prev._id),
        tag: prev.tag,
        title: prev.title,
        baseStore: "",
        otherStores: [],
        products: new Set(prev.sources.flatMap((s) => (s.products ?? []).map((p) => p.key))).size,
        linkErrors: [],
        ignoredOwnLinks: [],
        existed: true,
        plan: (prev.importPlan ?? null) as ImportPlan | null,
      };
    }
  }
  const all = await shopifyStores();
  const ownHosts = all.flatMap((s) => [s.shopDomain ?? "", s.displayUrl ?? ""]);
  const { sources, own } = splitOwnLinks(input.urls, ownHosts);
  if (!sources.length) throw new Error("Não há links de coleções ou produtos de outras lojas para importar.");

  const base = input.baseStore ? pickStore(all, input.baseStore) : await defaultBaseStore(all);
  if (!base) throw new Error(input.baseStore ? `Não encontrei a loja «${input.baseStore}».` : "Não há lojas ligadas à Shopify.");
  const workspaceId = String(base.workspaceId);
  const sameWs = all.filter((s) => String(s.workspaceId) === workspaceId);
  const others = (input.stores ?? []).length
    ? (input.stores ?? [])
        .map((k) => pickStore(sameWs, k))
        .filter((s): s is StoreRow => !!s && String(s._id) !== String(base._id))
    : sameWs.filter((s) => String(s._id) !== String(base._id) && DEFAULT_IMPORT_STATUSES.includes(s.status ?? ""));

  let tag = (input.tag ?? "").toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (tag.length < 2) {
    const tags = (await CollectionBuild.find({ workspaceId }).select("tag").lean()).map((b) => b.tag);
    tag = nextTag(tags, "AC");
  }

  const links = [];
  const linkErrors: string[] = [];
  const seen = new Set<string>();
  for (const raw of sources) {
    try {
      const l = newSourceLink(raw);
      const k = `${l.kind}:${l.domain}:${l.handle}`;
      if (seen.has(k)) continue;
      seen.add(k);
      links.push(l);
    } catch (e) {
      linkErrors.push(`${raw}: ${e instanceof Error ? e.message : "inválido"}`);
    }
  }
  if (!links.length) throw new Error(`Links inválidos: ${linkErrors.join(" · ")}`);

  await ensureCollectionBuildIndexes();
  const doc = await CollectionBuild.create({
    workspaceId,
    tag,
    title: tag,
    storeId: base._id,
    sources: links,
    origin: input.origin ?? null,
    importStoreIds: others.map((s) => s._id),
    importStoresChosen: true,
  });
  const fresh = await refreshSources(String(doc._id), workspaceId);
  const title = (sourceCollectionTitle(fresh) || tag).slice(0, 120);
  await CollectionBuild.updateOne({ _id: doc._id }, { $set: { title } });
  linkErrors.push(...fresh.sources.filter((s) => s.error).map((s) => `${s.url}: ${s.error}`));
  const otherStores = others.map((s) => s.name);
  const count = new Set(fresh.sources.flatMap((s) => (s.products ?? []).map((p) => p.key))).size;
  const plan = count ? await buildImportPlan(String(doc._id)) : null;
  return {
    buildId: String(doc._id),
    tag,
    title,
    baseStore: base.name,
    otherStores,
    products: count,
    linkErrors,
    ignoredOwnLinks: own,
    existed: false,
    plan,
  };
}

/* ------------------------------------------------------------------ */
/* Pedidos no grupo «Chefe JEL»                                        */
/* ------------------------------------------------------------------ */

export type WhatsAppImportRequest = {
  msg_id: string;
  at: string;
  sender: string;
  text: string;
  links: string[];
  own_links: string[];
  tag_in_text: string | null;
  build: null | { build_id: string; tag: string; state: string; review: string };
};

/** Mensagens do grupo «Chefe JEL» com links de lojas, e o que já foi feito com cada uma. */
export async function whatsAppImportRequests(days = 7): Promise<{ group: string | null; requests: WhatsAppImportRequest[] }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!bridge) return { group: null, requests: [] };
  const chat = await WhatsAppChat.findOne({
    workspaceId: String(bridge.workspaceId),
    name: new RegExp(`^${IMPORT_GROUP_NAME}$`, "i"),
  }).lean();
  if (!chat) return { group: null, requests: [] };
  const since = new Date(Date.now() - Math.min(Math.max(days, 1), 60) * 86_400_000);
  const rows = await WhatsAppMessage.find({
    workspaceId: bridge.workspaceId,
    chatJid: chat.jid,
    at: { $gte: since },
    text: /https?:\/\//i,
  })
    .sort({ at: 1 })
    .limit(100)
    .lean();
  const stores = await shopifyStores(String(bridge.workspaceId));
  const ownHosts = stores.flatMap((s) => [s.shopDomain ?? "", s.displayUrl ?? ""]);
  const builds = await CollectionBuild.find({ "origin.msgId": { $in: rows.map((r) => r.msgId) }, deletedAt: null })
    .select("tag origin importRun importReport importReview importItems importPlan importConfirmedAt")
    .lean();
  const byMsg = new Map(builds.map((b) => [String((b.origin as { msgId?: string } | null)?.msgId ?? ""), b]));
  const requests: WhatsAppImportRequest[] = [];
  for (const r of rows) {
    const links = linksInText(r.text);
    const split = splitOwnLinks(links, ownHosts);
    if (!split.sources.length) continue;
    const b = byMsg.get(r.msgId);
    let build: WhatsAppImportRequest["build"] = null;
    if (b) {
      const items = (b.importItems ?? []) as ImportItem[];
      const run = b.importRun as RunState | null;
      const review = b.importReview as { status?: string } | null;
      const state = b.importReport
        ? "importada"
        : b.importPlan && !b.importConfirmedAt
          ? "resumo por confirmar"
        : run?.until && new Date(run.until) > new Date()
          ? "a importar"
          : items.some((i) => i.status === "awaiting_copy")
            ? "à espera dos textos"
            : items.length
              ? "a meio"
              : "criada";
      build = {
        build_id: String(b._id),
        tag: b.tag,
        state,
        review: review?.status === "ok" ? "aprovada" : review?.status === "changes" ? "pediu alterações" : "por validar",
      };
    }
    requests.push({
      msg_id: r.msgId,
      at: r.at.toISOString(),
      sender: r.fromMe ? "número JEL" : r.senderName || "membro do grupo",
      text: r.text.slice(0, 1000),
      links: split.sources,
      own_links: split.own,
      tag_in_text: tagInText(r.text),
      build,
    });
  }
  return { group: chat.name, requests };
}

/** Origem de uma mensagem do grupo (para criar a montagem a partir dela). */
export async function whatsAppOrigin(msgId: string): Promise<{ origin: WhatsAppOrigin; links: string[]; tag: string | null }> {
  await connectToDatabase();
  const bridge = await WhatsAppBridge.findOne({ key: "default" }).select("workspaceId").lean();
  if (!bridge) throw new Error("A ponte WhatsApp não está ligada.");
  const chat = await WhatsAppChat.findOne({
    workspaceId: String(bridge.workspaceId),
    name: new RegExp(`^${IMPORT_GROUP_NAME}$`, "i"),
  }).lean();
  if (!chat) throw new Error(`O grupo «${IMPORT_GROUP_NAME}» não aparece na ponte.`);
  const m = await WhatsAppMessage.findOne({ workspaceId: bridge.workspaceId, chatJid: chat.jid, msgId }).lean();
  if (!m) throw new Error(`A mensagem ${msgId} não é do grupo «${IMPORT_GROUP_NAME}».`);
  return {
    origin: {
      kind: "whatsapp",
      chatJid: chat.jid,
      msgId: m.msgId,
      at: m.at.toISOString(),
      sender: m.fromMe ? "número JEL" : m.senderName || "membro do grupo",
      text: m.text.slice(0, 1000),
    },
    links: linksInText(m.text),
    tag: tagInText(m.text),
  };
}

/**
 * Ajustes ao resumo antes de confirmar: etiqueta e lojas. Refaz o resumo.
 * Depois de confirmada, a montagem já não se ajusta por aqui.
 */
export async function adjustImport(buildId: string, input: { tag?: string; stores?: string[] }): Promise<ImportPlan> {
  await connectToDatabase();
  const b = await CollectionBuild.findOne({ _id: buildId, deletedAt: null });
  if (!b) throw new Error("Montagem não encontrada.");
  if (b.importConfirmedAt) throw new Error("A importação já foi confirmada: os ajustes fazem-se nas lojas ou numa montagem nova.");
  const tag = (input.tag ?? "").toUpperCase().replace(/[^A-Z0-9_-]/g, "");
  if (tag.length >= 2) b.tag = tag;
  if (input.stores) {
    const sameWs = (await shopifyStores(String(b.workspaceId))).filter((s) => String(s._id) !== String(b.storeId));
    const picked = input.stores.map((k) => pickStore(sameWs, k)).filter((s): s is StoreRow => !!s);
    b.set("importStoreIds", picked.map((s) => s._id));
    b.importStoresChosen = true;
  }
  await b.save();
  return buildImportPlan(buildId);
}
