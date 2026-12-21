import "server-only";

import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { adminGqlFor, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { publicationIds, shopLocale, sourceCollectionTitle, type StoreLean } from "@/lib/collection-build/service";
import { rateBetween, sourceCurrency, type ImportItem } from "@/lib/collection-build/direct-import";
import type { CopyStore } from "@/lib/collection-build/import-copy";
import {
  checkCollection,
  checkProduct,
  describeChanges,
  expectedPrice,
  type ImportCheck,
  type ImportPlan,
  type ImportReport,
  type PlanStore,
  type LiveProduct,
  type ReportProduct,
  type ReportStore,
} from "@/lib/collection-build/import-checks";

/**
 * Relatório de uma importação: o que mudou em relação à origem (preços,
 * textos, opções, etiquetas, coleção) e a verificação de cada produto lido de
 * volta da Shopify contra as regras da app. Fica gravado na montagem.
 */

type GqlProduct = {
  id: string;
  title: string;
  status: string;
  vendor: string;
  tags: string[];
  templateSuffix: string | null;
  descriptionHtml: string;
  seo: { title: string | null };
  options: Array<{ name: string; values: string[] }>;
  resourcePublicationsCount: { count: number } | null;
  mediaCount: { count: number } | null;
  variants: {
    nodes: Array<{
      price: string;
      compareAtPrice: string | null;
      inventoryItem: { tracked: boolean } | null;
      image: { url: string } | null;
    }>;
  };
};

const PRODUCTS_QUERY = `query($ids:[ID!]!){ nodes(ids:$ids){ ... on Product { id title status vendor tags templateSuffix descriptionHtml
  seo{ title } options{ name values } resourcePublicationsCount{ count } mediaCount{ count }
  variants(first:100){ nodes{ price compareAtPrice inventoryItem{ tracked } image{ url } } } } } }`;

const COLLECTION_QUERY = `query($id:ID!){ collection(id:$id){ title handle onlineStoreUrl products(first:250){ nodes{ id } } }
  shop{ primaryDomain{ url } } }`;

async function readProducts(gql: AdminGql, ids: string[]): Promise<Map<string, GqlProduct>> {
  const out = new Map<string, GqlProduct>();
  for (let i = 0; i < ids.length; i += 25) {
    const d = await gql<{ nodes: Array<GqlProduct | null> }>(PRODUCTS_QUERY, { ids: ids.slice(i, i + 25) });
    for (const n of d.nodes) if (n?.id) out.set(n.id, n);
  }
  return out;
}

function toLive(p: GqlProduct): LiveProduct {
  return {
    id: p.id,
    title: p.title,
    status: p.status,
    vendor: p.vendor,
    tags: p.tags,
    descriptionHtml: p.descriptionHtml ?? "",
    seoTitle: p.seo?.title ?? "",
    options: p.options,
    published: p.resourcePublicationsCount?.count ?? 0,
    media: p.mediaCount?.count ?? 0,
    variants: p.variants.nodes.map((v) => ({
      price: Number(v.price),
      compareAt: v.compareAtPrice != null ? Number(v.compareAtPrice) : null,
      tracked: Boolean(v.inventoryItem?.tracked),
      hasImage: Boolean(v.image?.url),
    })),
  };
}

const mostCommon = (xs: string[]) => {
  const n = new Map<string, number>();
  xs.forEach((x) => n.set(x, (n.get(x) ?? 0) + 1));
  return [...n.entries()].sort((a, b) => b[1] - a[1])[0]?.[0] ?? "";
};

/** Gera (ou volta a gerar) o relatório e grava-o na montagem. */
export async function buildImportReport(buildId: string, opts: { resetReview?: boolean } = {}): Promise<ImportReport> {
  await connectToDatabase();
  const build = await CollectionBuild.findOne({ _id: buildId, deletedAt: null });
  if (!build) throw new Error("Montagem não encontrada.");
  const items = (build.importItems ?? []) as ImportItem[];
  if (!items.length) throw new Error("Esta montagem ainda não foi importada.");
  const info = (build.importStoreInfo ?? {}) as Record<string, CopyStore>;
  const baseId = String(build.storeId);
  const storeIds = [baseId, ...Object.keys(info).filter((k) => k !== baseId)];
  const storeDocs = (await Store.find({ _id: { $in: storeIds }, deletedAt: null }).lean()) as StoreLean[];
  const byId = new Map(storeDocs.map((s) => [String(s._id), s]));

  const srcProducts = new Map<string, { price: number; title: string; domain: string; imageUrl: string }>();
  for (const l of build.sources) {
    for (const p of l.products ?? []) {
      if (!srcProducts.has(p.key)) {
        srcProducts.set(p.key, { price: p.price ?? 0, title: p.title ?? "", domain: l.domain, imageUrl: p.imageUrl ?? "" });
      }
    }
  }
  const domains = [...new Set(build.sources.map((l) => l.domain))];
  const srcCurrency = domains[0] ? await sourceCurrency(domains[0]) : "EUR";
  const collTag = build.importCollectionTag || build.tag;
  const lotTag = build.tag;
  const productTag = String(build.productTag ?? "").trim();
  const mustTags = (jel: string) => [...new Set([collTag, lotTag, productTag, jel].filter(Boolean))];

  const checks: ImportCheck[] = [];
  const stores: ReportStore[] = [];
  const products: ReportProduct[] = items
    .filter((i) => i.status === "done")
    .map((i) => ({
      jel: i.jel ?? "",
      sourceTitle: srcProducts.get(i.sourceKey)?.title || i.title,
      sourcePrice: srcProducts.get(i.sourceKey)?.price ?? 0,
      created: !i.existing,
      image: i.baseImage || i.imageUrl,
      stores: {},
    }));
  const productByJel = new Map(products.map((p) => [p.jel, p]));
  const done = items.filter((i) => i.status === "done");
  const urls = (build.importCollectionUrls ?? {}) as Record<string, string>;
  const titles = (build.importCollectionTitles ?? {}) as Record<string, string>;
  const basePrices = new Map<string, number>();

  for (const sid of storeIds) {
    const store = byId.get(sid);
    const ci = info[sid];
    if (!store) continue;
    const gql = adminGqlFor(store);
    const name = ci?.name || store.name;
    const currency = ci?.currency || store.currency || "EUR";
    const lang = (ci?.locale || "en").slice(0, 2).toLowerCase();
    const isBase = sid === baseId;
    let channels = 0;
    try {
      channels = (await publicationIds(gql)).length;
    } catch {
      channels = 0;
    }
    const baseCurrency = info[baseId]?.currency || byId.get(baseId)?.currency || "EUR";
    const rate = isBase ? await rateBetween(srcCurrency, currency) : await rateBetween(baseCurrency, currency);
    const ids = done.map((i) => i.stores?.[sid]).filter((x): x is string => !!x);
    let live = new Map<string, GqlProduct>();
    try {
      live = await readProducts(gql, ids);
    } catch (e) {
      checks.push({ level: "erro", store: name, text: `não consegui ler os produtos (${e instanceof Error ? e.message : "erro"}).` });
    }
    const templates: string[] = [];
    let created = 0;
    let tagged = 0;
    for (const item of done) {
      const pid = item.stores?.[sid];
      if (!pid) continue;
      const p = live.get(pid);
      const jel = item.jel ?? "";
      if (!p) {
        checks.push({ level: "erro", store: name, jel, text: "o produto já não existe na loja." });
        continue;
      }
      const lp = toLive(p);
      if (isBase) basePrices.set(jel, lp.variants[0]?.price ?? 0);
      const wasCreated = !item.existing && !!item.copies?.[sid];
      if (wasCreated) {
        created += 1;
        templates.push(p.templateSuffix || "Default product");
      } else tagged += 1;
      const srcPrice = srcProducts.get(item.sourceKey)?.price ?? 0;
      const price = !wasCreated
        ? null
        : isBase
          ? expectedPrice(srcPrice, rate)
          : expectedPrice(basePrices.get(jel) ?? 0, rate);
      checks.push(
        ...checkProduct(
          lp,
          { name, lang, currency, closing: ci?.closing ?? "", channels },
          { jel, created: wasCreated, tags: mustTags(jel), price, sourceDomain: srcProducts.get(item.sourceKey)?.domain },
        ),
      );
      const row = productByJel.get(jel);
      if (row) {
        row.stores[sid] = {
          title: p.title,
          price: lp.variants[0]?.price ?? null,
          compareAt: lp.variants[0]?.compareAt ?? null,
          options: p.options
            .filter((o) => !(o.values.length === 1 && /^default title$/i.test(o.values[0])))
            .map((o) => `${o.name}: ${o.values.slice(0, 8).join(", ")}${o.values.length > 8 ? "…" : ""}`)
            .join(" · "),
        };
      }
    }

    // Coleção: todos os produtos e pela ordem do plano.
    const collectionId = isBase
      ? build.collectionId
      : (build.targets.find((t) => String(t.storeId) === sid)?.collectionId ?? "");
    let collectionTitle = titles[sid] || "";
    let collectionUrl = urls[sid] || "";
    if (collectionId) {
      try {
        const d = await gql<{
          collection: { title: string; handle: string; onlineStoreUrl: string | null; products: { nodes: Array<{ id: string }> } } | null;
          shop: { primaryDomain: { url: string } };
        }>(COLLECTION_QUERY, { id: collectionId });
        if (!d.collection) {
          checks.push({ level: "erro", store: name, text: "a coleção foi apagada." });
        } else {
          collectionTitle = d.collection.title;
          collectionUrl ||= d.collection.onlineStoreUrl || `${d.shop.primaryDomain.url.replace(/\/$/, "")}/collections/${d.collection.handle}`;
          const expected = (build.plan ?? [])
            .map((pl) => (isBase ? pl.productId : done.find((i) => i.jel === pl.jel)?.stores?.[sid]))
            .filter((x): x is string => !!x);
          checks.push(...checkCollection(name, expected, d.collection.products.nodes.map((n) => n.id)));
        }
      } catch (e) {
        checks.push({ level: "aviso", store: name, text: `não consegui ler a coleção (${e instanceof Error ? e.message : "erro"}).` });
      }
    } else if (ids.length) {
      checks.push({ level: "erro", store: name, text: "a coleção ainda não foi criada." });
    }
    stores.push({
      id: sid,
      name,
      currency,
      lang,
      base: isBase,
      rate,
      collectionTitle,
      collectionUrl,
      created,
      tagged,
      template: mostCommon(templates),
    });
  }

  const failed = items
    .filter((i) => i.status !== "done")
    .map((i) => ({
      title: i.title,
      error: i.status === "awaiting_copy" ? "à espera dos textos" : i.error || "por importar",
    }));
  const partial: Omit<ImportReport, "changes" | "counts"> = {
    at: new Date().toISOString(),
    tag: lotTag,
    collectionTag: collTag,
    origin: {
      urls: build.sources.map((l) => l.url),
      domains,
      currency: srcCurrency,
      title: sourceCollectionTitle(build) || build.title,
    },
    stores,
    products,
    checks,
    failed,
  };
  const report: ImportReport = {
    ...partial,
    changes: describeChanges(partial),
    counts: {
      products: products.length,
      created: products.filter((p) => p.created).length,
      existing: products.filter((p) => !p.created).length,
      errors: checks.filter((c) => c.level === "erro").length + failed.length,
      warnings: checks.filter((c) => c.level === "aviso").length,
    },
  };
  const set: Record<string, unknown> = { importReport: report };
  if (opts.resetReview) set.importReview = null;
  await CollectionBuild.updateOne({ _id: build._id }, { $set: set });
  return report;
}

/**
 * Resumo do que a importação vai fazer (lojas, etiqueta, câmbios, exemplos de
 * preço, tamanhos, línguas). Grava-o na montagem; a importação só arranca
 * depois de confirmado.
 */
export async function buildImportPlan(buildId: string): Promise<ImportPlan> {
  await connectToDatabase();
  const build = await CollectionBuild.findOne({ _id: buildId, deletedAt: null });
  if (!build) throw new Error("Montagem não encontrada.");
  const baseId = String(build.storeId);
  const otherIds = build.importStoresChosen ? (build.importStoreIds ?? []).map(String) : [];
  const docs = (await Store.find({ _id: { $in: [baseId, ...otherIds] }, deletedAt: null }).lean()) as StoreLean[];
  const byId = new Map(docs.map((s) => [String(s._id), s]));
  const domains = [...new Set(build.sources.map((l) => l.domain))];
  const srcCurrency = domains[0] ? await sourceCurrency(domains[0]) : "EUR";

  const info = async (id: string, from: string): Promise<PlanStore | null> => {
    const s = byId.get(id);
    if (!s) return null;
    const loc = await shopLocale(adminGqlFor(s)).catch(() => null);
    const currency = loc?.currency || s.currency || "EUR";
    return {
      id,
      name: loc?.name || s.name,
      currency,
      lang: (loc?.locale || "en").slice(0, 2).toLowerCase(),
      rate: await rateBetween(from, currency),
      ukSizes: currency === "GBP",
    };
  };
  const base = await info(baseId, srcCurrency);
  if (!base) throw new Error("A loja base não tem ligação à Shopify.");
  const others = (await Promise.all(otherIds.map((id) => info(id, base.currency)))).filter((x): x is PlanStore => !!x);

  const seen = new Set<string>();
  const products: Array<{ title: string; price: number }> = [];
  for (const l of build.sources) {
    for (const p of l.products ?? []) {
      if (seen.has(p.key)) continue;
      seen.add(p.key);
      products.push({ title: p.title ?? "", price: p.price ?? 0 });
    }
  }
  const examples = products
    .filter((p) => p.price > 0)
    .slice(0, 3)
    .map((p) => {
      const basePrice = expectedPrice(p.price, base.rate);
      const prices: Record<string, number | null> = { [base.id]: basePrice };
      for (const o of others) prices[o.id] = basePrice == null ? null : expectedPrice(basePrice, o.rate);
      return { title: p.title, sourcePrice: p.price, prices };
    });
  const plan: ImportPlan = {
    at: new Date().toISOString(),
    tag: build.importCollectionTag || build.tag,
    title: sourceCollectionTitle(build) || build.title,
    urls: build.sources.map((l) => l.url),
    sourceCurrency: srcCurrency,
    products: products.length,
    examples,
    base,
    others,
  };
  await CollectionBuild.updateOne({ _id: build._id }, { $set: { importPlan: plan, importConfirmedAt: null } });
  return plan;
}
