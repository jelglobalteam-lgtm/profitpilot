import "server-only";

import { adminGqlFor, type AdminGql } from "@/lib/collection-build/shopify-admin";
import type { StoreLean } from "@/lib/collection-build/service";

/**
 * Product pages (templates de produto) de uma loja, como no editor do tema:
 * o nome e quantos produtos estão atribuídos a cada uma.
 * suffix "" = a product page por defeito (templates/product.json).
 */
export type ProductTemplate = { suffix: string; name: string; count: number };

export type StoreTemplates = {
  storeId: string;
  storeName: string;
  templates: ProductTemplate[];
  error: string;
};

const FILE_RE = /^templates\/product(?:\.([^/]+))?\.(?:json|liquid)$/i;

/** Ficheiros templates/product*.json do tema publicado. */
async function themeTemplates(gql: AdminGql): Promise<string[]> {
  const t = await gql<{ themes: { nodes: Array<{ id: string }> } }>(`{ themes(first:1, roles:[MAIN]){ nodes{ id } } }`);
  const id = t.themes.nodes[0]?.id;
  if (!id) throw new Error("A loja não tem tema publicado.");
  const out = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < 5; page++) {
    const d: {
      theme: {
        files: { nodes: Array<{ filename: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } };
      } | null;
    } = await gql(
      `query($id:ID!, $after:String){ theme(id:$id){ files(first:250, after:$after, filenames:["templates/product*"]){ nodes{ filename } pageInfo{ hasNextPage endCursor } } } }`,
      { id, after },
    );
    const files = d.theme?.files;
    if (!files) break;
    for (const f of files.nodes) {
      const m = FILE_RE.exec(f.filename);
      if (m) out.add((m[1] ?? "").toLowerCase());
    }
    if (!files.pageInfo.hasNextPage) break;
    after = files.pageInfo.endCursor;
  }
  return [...out];
}

/** Quantos produtos usam cada product page (lê só o campo templateSuffix). */
async function templateCounts(gql: AdminGql): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  let after: string | null = null;
  for (let page = 0; page < 40; page++) {
    const d: {
      products: {
        nodes: Array<{ templateSuffix: string | null }>;
        pageInfo: { hasNextPage: boolean; endCursor: string | null };
      };
    } = await gql(
      `query($after:String){ products(first:250, after:$after){ nodes{ templateSuffix } pageInfo{ hasNextPage endCursor } } }`,
      { after },
    );
    for (const n of d.products.nodes) {
      const k = (n.templateSuffix ?? "").toLowerCase();
      counts.set(k, (counts.get(k) ?? 0) + 1);
    }
    if (!d.products.pageInfo.hasNextPage) break;
    after = d.products.pageInfo.endCursor;
  }
  return counts;
}

export async function storeProductTemplates(store: StoreLean): Promise<StoreTemplates> {
  const base = { storeId: String(store._id), storeName: store.name };
  try {
    const gql = adminGqlFor(store);
    const [files, counts] = await Promise.all([themeTemplates(gql).catch(() => null), templateCounts(gql)]);
    // Sem acesso ao tema: mostra pelo menos as que os produtos já usam.
    const suffixes = new Set(files ?? [...counts.keys()]);
    suffixes.add("");
    const templates = [...suffixes]
      .map((suffix) => ({ suffix, name: suffix || "Default product", count: counts.get(suffix) ?? 0 }))
      .sort((a, b) => (a.suffix === "" ? -1 : b.suffix === "" ? 1 : a.name.localeCompare(b.name)));
    return {
      ...base,
      templates,
      error: files ? "" : "Sem acesso ao tema: só aparecem as product pages que já têm produtos.",
    };
  } catch (e) {
    return { ...base, templates: [], error: e instanceof Error ? e.message : "Não foi possível ler a loja." };
  }
}
