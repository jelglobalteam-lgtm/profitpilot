import "server-only";
import type { CurrentUser } from "@/lib/auth";
import { assertNotPaused } from "@/lib/automation-pause";
import type { ImportItem } from "@/lib/collection-build/direct-import";
import { publicationIds, publishEverywhere, type StoreLean } from "@/lib/collection-build/service";
import { adminGqlFor, userErrorsMessage, type AdminGql } from "@/lib/collection-build/shopify-admin";
import { approvableBuild, mainStore } from "@/lib/collection-flow/access";
import { acceptedCost } from "@/lib/collection-flow/pieces";
import { atLeast, contentKey, floorPrice, pageOpened, publishProblems, type DraftContent, type DraftProduct, type PriceRules } from "@/lib/collection-flow/publish-core";
import { contentDigest, publicationSeal, sealOk } from "@/lib/collection-flow/seal";
import { priceEuFeeEur } from "@/lib/eu-price-fee";
import { BuildPiece } from "@/models/BuildPiece";
import { CollectionBuild, type CollectionBuildDoc } from "@/models/CollectionBuild";

const LOCK_MS = 6 * 60_000;

type Node = {
  id: string; title: string; handle: string; descriptionHtml: string; productType: string; status: string; templateSuffix: string | null; tags: string[]; seo: { title: string | null; description: string | null };
  onlineStoreUrl: string | null; onlineStorePreviewUrl: string | null; options: { name: string; values: string[] }[];
  media: { nodes: { id: string; status: string; preview: { image: { url: string } | null } | null }[]; pageInfo: { hasNextPage: boolean } };
  variants: { nodes: { id: string; title: string; price: string; compareAtPrice: string | null }[]; pageInfo: { hasNextPage: boolean } };
};
const FIELDS = `id title handle descriptionHtml productType status templateSuffix tags seo{ title description } onlineStoreUrl onlineStorePreviewUrl options{ name values }
  media(first:50){ nodes{ id status preview{ image{ url } } } pageInfo{ hasNextPage } } variants(first:100){ nodes{ id title price compareAtPrice } pageInfo{ hasNextPage } }`;

export type Extra = { image: string; previewUrl: string; liveUrl: string };
export type Reading = { content: DraftContent; rules: PriceRules; expected: number; extra: Record<string, Extra>; pageUrl: string; problems: string[]; digest: string; gql: AdminGql };

/** Lê na Shopify o que vai ser publicado. É sempre isto, e nunca o que está guardado na app, que se mostra, sela e confere. */
export async function readPublication(build: CollectionBuildDoc): Promise<Reading> {
  const store = await mainStore(build);
  const gql = adminGqlFor(store as unknown as StoreLean);
  const [pieces, feeEur] = await Promise.all([BuildPiece.find({ buildId: build._id }).lean(), priceEuFeeEur(store)]);
  const items = ((build.importItems ?? []) as ImportItem[]).filter((i) => i.status === "done" && i.baseProductId);
  // Duas peças podem dar o mesmo produto: conta o custo mais alto, e só se todas tiverem custo.
  const costs = new Map<string, (number | null)[]>();
  for (const i of items) {
    const piece = pieces.find((p) => p.key === i.sourceKey);
    costs.set(i.baseProductId!, [...(costs.get(i.baseProductId!) ?? []), piece ? acceptedCost(piece) : null]);
  }
  const brands = new Map<string, string[]>();
  for (const i of items) if (!i.existing) brands.set(i.baseProductId!, [...(brands.get(i.baseProductId!) ?? []), ...(i.sourceBrands ?? [])]);
  const ids = [...costs.keys()];
  const nodes: Node[] = [];
  for (let i = 0; i < ids.length; i += 10) {
    const d = await gql<{ nodes: (Node | null)[] }>(`query($ids:[ID!]!){ nodes(ids:$ids){ ... on Product{ ${FIELDS} } } }`, { ids: ids.slice(i, i + 10) });
    nodes.push(...d.nodes.filter((n): n is Node => Boolean(n?.id)));
  }
  const d = await gql<{
    shop: { currencyCode: string; primaryDomain: { url: string } };
    collection?: { id: string; title: string; handle: string; descriptionHtml: string } | null;
  }>(
    build.collectionId
      ? `query($id:ID!){ shop{ currencyCode primaryDomain{ url } } collection(id:$id){ id title handle descriptionHtml } }`
      : `{ shop{ currencyCode primaryDomain{ url } } }`,
    build.collectionId ? { id: build.collectionId } : {},
  );
  const locale = ((build.importStoreInfo ?? {}) as Record<string, { locale?: string }>)[String(build.storeId)]?.locale ?? "";
  const rules = { currency: d.shop.currencyCode, feeEur, lang: locale.slice(0, 2).toLowerCase() };
  const products = nodes.map((n): DraftProduct => {
    const c = costs.get(n.id)!;
    return {
      id: n.id, title: n.title, handle: n.handle, descriptionHtml: n.descriptionHtml ?? "", productType: n.productType ?? "", seoTitle: n.seo?.title ?? "", seoDescription: n.seo?.description ?? "",
      template: n.templateSuffix ?? "", tags: n.tags, status: n.status, options: n.options,
      variants: n.variants.nodes.map((v) => ({ id: v.id, title: v.title, price: Number(v.price), compareAt: v.compareAtPrice != null ? Number(v.compareAtPrice) : null })),
      media: n.media.nodes.map((m) => ({ id: m.id, ready: m.status === "READY" })),
      costEur: c.some((x) => x == null) ? null : Math.max(...(c as number[])),
      brands: brands.get(n.id),
    };
  });
  const content = { collection: d.collection ? { id: d.collection.id, title: d.collection.title, descriptionHtml: d.collection.descriptionHtml ?? "" } : null, products };
  const problems = publishProblems(content, rules, new Set([...ids, ...pieces.filter((p) => !items.some((i) => i.sourceKey === p.key)).map((p) => p.key)]).size);
  // O que não se conseguiu ler por inteiro não pode ficar aprovado.
  for (const n of nodes) if (n.variants.pageInfo.hasNextPage || n.media.pageInfo.hasNextPage) problems.push(`${n.title}: tem variantes ou fotografias a mais para conferir aqui.`);
  const tag = (build.importCollectionTag || build.tag).toLowerCase();
  for (const p of products) if (!p.tags.some((t) => t.toLowerCase() === tag)) problems.push(`${p.title}: falta a etiqueta ${build.importCollectionTag || build.tag}, por isso não entra na coleção.`);
  return {
    content, rules, expected: ids.length, problems, gql,
    digest: contentDigest(contentKey(content, rules)),
    extra: Object.fromEntries(nodes.map((n) => [n.id, { image: n.media.nodes[0]?.preview?.image?.url ?? "", previewUrl: n.onlineStorePreviewUrl ?? "", liveUrl: n.onlineStoreUrl ?? "" }])),
    pageUrl: d.collection ? `${d.shop.primaryDomain.url.replace(/\/$/, "")}/collections/${d.collection.handle}` : "",
  };
}

/** Sobe para o mínimo os preços dos rascunhos que ficaram abaixo dele. Nunca mexe num produto já ativo. */
export async function raisePrices(user: CurrentUser, buildId: string): Promise<{ changed: number }> {
  const build = await approvableBuild(user, buildId);
  if (build.publication) throw new Error("Esta coleção já teve o sim final.");
  await assertNotPaused();
  const r = await readPublication(build);
  let changed = 0;
  for (const p of r.content.products) {
    if (p.costEur == null || p.status !== "DRAFT") continue;
    const floor = floorPrice(p.costEur, r.rules);
    const variants = p.variants.filter((v) => v.price < floor).map((v) => {
      const next = atLeast(v, floor);
      return { id: v.id, price: next.price.toFixed(2), compareAtPrice: next.compareAt?.toFixed(2) ?? null };
    });
    if (!variants.length) continue;
    const d = await r.gql<{ productVariantsBulkUpdate: { userErrors: { message: string }[] } }>(
      `mutation($id:ID!,$v:[ProductVariantsBulkInput!]!){ productVariantsBulkUpdate(productId:$id, variants:$v){ userErrors{ message } } }`,
      { id: p.id, v: variants },
    );
    const err = userErrorsMessage(d.productVariantsBulkUpdate.userErrors);
    if (err) throw new Error(`${p.title}: ${err}`);
    changed++;
  }
  return { changed };
}

/** O sim final. `seen` é o resumo do que a pessoa tinha no ecrã: se entretanto mudou alguma coisa, volta a pedir. */
export async function approvePublication(user: CurrentUser, buildId: string, seen: string): Promise<void> {
  const build = await approvableBuild(user, buildId);
  if (build.publishedAt) throw new Error("A coleção já está publicada.");
  await assertNotPaused();
  const run = build.importRun as { until?: string | null } | null;
  if (run?.until && new Date(run.until) > new Date()) throw new Error("Os rascunhos ainda estão a ser criados.");
  const r = await readPublication(build);
  if (r.problems.length) throw new Error(r.problems[0]);
  if (r.digest !== seen) throw new Error("Alguma coisa mudou na loja desde que abriu esta página. Veja outra vez antes de publicar.");
  const at = new Date();
  const publication = {
    status: "a_publicar" as const, at, by: user.id, byName: user.name, digest: r.digest, seal: publicationSeal({ id: String(build._id), digest: r.digest, at, by: user.id }), error: "", lockedUntil: new Date(at.getTime() + LOCK_MS), pageUrl: "",
  };
  // Um sim novo só entra se não houver outro a correr.
  const claimed = await CollectionBuild.updateOne(
    { _id: build._id, publishedAt: null, $or: [{ publication: null }, { "publication.status": "falhou" }, { "publication.status": "a_publicar", "publication.lockedUntil": { $lt: at } }] },
    { $set: { publication } },
  );
  if (!claimed.modifiedCount) throw new Error("A publicação já está a correr.");
  await publish(buildId);
}

/** Continua uma publicação que ficou a meio, com o mesmo sim. Se o conteúdo mudou, é preciso um sim novo. */
export async function resumePublication(user: CurrentUser, buildId: string): Promise<void> {
  const build = await approvableBuild(user, buildId);
  const now = new Date();
  const claimed = await CollectionBuild.updateOne(
    { _id: build._id, publishedAt: null, $or: [{ "publication.status": "falhou" }, { "publication.status": "a_publicar", "publication.lockedUntil": { $lt: now } }] },
    { $set: { "publication.status": "a_publicar", "publication.error": "", "publication.lockedUntil": new Date(now.getTime() + LOCK_MS) } },
  );
  if (!claimed.modifiedCount) throw new Error("Não há nenhuma publicação a meio.");
  await publish(buildId);
}

async function publish(buildId: string): Promise<void> {
  try {
    const build = await CollectionBuild.findById(buildId).lean();
    const p = build?.publication;
    if (!build || !p || !sealOk(publicationSeal({ id: String(build._id), digest: p.digest, at: p.at, by: String(p.by) }), p.seal)) throw new Error("O sim final não é válido. Aprove outra vez.");
    await assertNotPaused();
    const r = await readPublication(build);
    if (r.problems.length) throw new Error(r.problems[0]);
    if (r.digest !== p.digest) throw new Error("O conteúdo mudou depois do sim. Veja e aprove outra vez.");
    const pubs = await publicationIds(r.gql);
    if (!pubs.length) throw new Error("A loja não tem canais de venda.");
    // Cada passo pode repetir-se sem efeito, por isso retomar é correr tudo outra vez.
    for (const x of r.content.products) {
      if (x.status === "ACTIVE") continue;
      await assertNotPaused();
      const d = await r.gql<{ productUpdate: { userErrors: { message: string }[] } }>(`mutation($product:ProductUpdateInput!){ productUpdate(product:$product){ userErrors{ message } } }`, { product: { id: x.id, status: "ACTIVE" } });
      const err = userErrorsMessage(d.productUpdate.userErrors);
      if (err) throw new Error(`${x.title}: ${err}`);
    }
    await publishEverywhere(r.gql, r.content.products.map((x) => x.id), pubs);
    await publishEverywhere(r.gql, [r.content.collection!.id], pubs);
    const after = await readPublication(build);
    const missing = after.content.products.filter((x) => x.status !== "ACTIVE" || !after.extra[x.id]?.liveUrl);
    if (missing.length) throw new Error(`Ficou por publicar na loja: ${missing.map((x) => x.title).join(", ")}.`);
    if (after.digest !== p.digest) throw new Error("O conteúdo mudou durante a publicação. Veja e aprove outra vez.");
    if (!(await opens(after.pageUrl))) throw new Error("Os produtos estão publicados, mas a página da coleção ainda não abre. Continue daqui a um minuto.");
    await CollectionBuild.updateOne({ _id: build._id }, { $set: { "publication.status": "publicada", "publication.error": "", "publication.lockedUntil": null, "publication.pageUrl": after.pageUrl, publishedAt: new Date() } });
  } catch (e) {
    const error = e instanceof Error ? e.message : "A publicação falhou.";
    await CollectionBuild.updateOne({ _id: buildId, publishedAt: null }, { $set: { "publication.status": "falhou", "publication.error": error.slice(0, 500), "publication.lockedUntil": null } });
    throw e;
  }
}

/** Uma página acabada de publicar pode demorar uns segundos a aparecer. */
async function opens(url: string): Promise<boolean> {
  for (let i = 0; i < 4; i++) {
    if (i) await new Promise((ok) => setTimeout(ok, 5000));
    const res = await fetch(url, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(15_000) }).catch(() => null);
    if (res && pageOpened(res.status, res.url)) return true;
  }
  return false;
}
