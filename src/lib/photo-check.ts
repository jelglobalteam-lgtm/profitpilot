import "server-only";
import mongoose from "mongoose";
import { connectToDatabase } from "@/lib/db";
import { resolveMailbox } from "@/lib/mailbox";
import { SHOP_BY_STORE } from "@/lib/mail/case-send";
import { senderOf } from "@/lib/mail/case-send-core";
import { parsePhotosLink, readClientPhotos, type ClientPhotos } from "@/lib/mail/case-photos";
import { photoToJpeg } from "@/lib/mail/photos";
import { buildItems, ordersOf, type CompareItem, type ComparePart, type OrderLine, type PhotoCheck } from "@/lib/photo-check-core";
import { disputableParts } from "@/lib/primeflow";
import { isShippingProtection } from "@/lib/shipping-protection";
import { loadStores, storeGql } from "@/lib/store-gql";
import { CsCase } from "@/models/CsCase";
import { CsCaseImage } from "@/models/CsCaseImage";

export type CompareCase = { _id: mongoose.Types.ObjectId; store: string; orderNumber: string; customerEmail: string; photosLink?: { url?: string | null; count?: number | null } | null; photoCheck?: { items?: PhotoCheck["items"] } | null };

export async function compareCase(id: string, workspaceId: string): Promise<CompareCase | null> {
  if (!mongoose.isValidObjectId(id)) return null;
  await connectToDatabase();
  return CsCase.findOne(
    { _id: id, workspaceId: new mongoose.Types.ObjectId(workspaceId), deletedAt: null },
    { store: 1, orderNumber: 1, customerEmail: 1, photosLink: 1, photoCheck: 1 },
  ).lean<CompareCase>();
}

const ORDER_QUERY = `query($q: String!) { orders(first: 5, query: $q) { nodes { name legacyResourceId lineItems(first: 50) { nodes {
  title variantTitle currentQuantity image { url }
  variant { legacyResourceId image { url } }
  product { onlineStoreUrl images(first: 8) { nodes { url } } }
} } } } }`;

type ShopLine = {
  title: string;
  variantTitle: string | null;
  currentQuantity: number;
  image: { url: string } | null;
  variant: { legacyResourceId: string; image: { url: string } | null } | null;
  product: { onlineStoreUrl: string | null; images: { nodes: { url: string }[] } } | null;
};
type ShopOrders = { errors?: unknown; data?: { orders?: { nodes: { name: string; legacyResourceId: string; lineItems: { nodes: ShopLine[] } }[] } } };

function toLine(order: string, l: ShopLine): OrderLine {
  const images = [l.variant?.image?.url, l.image?.url, ...(l.product?.images.nodes ?? []).map((i) => i.url)].filter((u): u is string => Boolean(u));
  const page = l.product?.onlineStoreUrl ?? "";
  return {
    order,
    title: l.title,
    variant: l.variantTitle && l.variantTitle !== "Default Title" ? l.variantTitle : "",
    quantity: l.currentQuantity,
    url: page && l.variant ? `${page}?variant=${l.variant.legacyResourceId}` : page,
    images: [...new Set(images)],
  };
}

export type Comparison = { items: CompareItem[]; others: ComparePart[]; partsError: string; orderIds: Record<string, number> };

/** O que o cliente comprou, com as imagens do site e as partes da PrimeFlow. Só leitura. */
export async function loadComparison(c: CompareCase): Promise<Comparison> {
  const shop = SHOP_BY_STORE[c.store];
  if (!shop) throw new Error("Esta loja não está ligada ao Shopify pela app.");
  const numbers = ordersOf(c.orderNumber);
  if (!numbers.length) throw new Error("O caso não tem o número da encomenda.");
  const gql = storeGql(await loadStores());
  const found = await Promise.all(
    numbers.map(async (n) => {
      const r = (await gql(shop, ORDER_QUERY, { q: `name:#${n}` })) as ShopOrders;
      if (!r.data?.orders) throw new Error("O Shopify não devolveu a encomenda. Tente outra vez.");
      const o = r.data.orders.nodes.find((x) => x.name === `#${n}`);
      return o ? { n, id: Number(o.legacyResourceId), lines: o.lineItems.nodes } : null;
    }),
  );
  const orders = found.filter((o) => o !== null);
  if (!orders.length) throw new Error(`Não encontrei a encomenda ${c.orderNumber} no Shopify.`);
  const lines = orders.flatMap((o) => o.lines.filter((l) => l.currentQuantity > 0 && !isShippingProtection(l.title)).map((l) => toLine(o.n, l)));

  // Sem a PrimeFlow ainda se compara e se responde; só não se abre a disputa.
  let parts: ComparePart[] = [];
  let partsError = "";
  try {
    parts = (await disputableParts(orders.map((o) => o.id))).map(({ part, blocked }) => ({ number: part.number, item: part.item, quote: part.quote, blocked }));
    if (!parts.length) partsError = "Esta encomenda não está na PrimeFlow.";
  } catch (e) {
    partsError = e instanceof Error ? e.message : "Não foi possível falar com a PrimeFlow.";
  }
  return { ...buildItems(lines, parts), partsError, orderIds: Object.fromEntries(orders.map((o) => [o.n, o.id])) };
}

/** Fotografias do cliente nos emails. As que a rotina guardou na app leem-se à parte, por id. */
export async function loadClientPhotos(c: CompareCase, opts: { all?: boolean; maxPx?: number; skipOwn?: boolean; fast?: boolean } = {}): Promise<ClientPhotos> {
  const sender = senderOf(c.store);
  if (!sender) throw new Error("Loja sem caixa de email conhecida.");
  return readClientPhotos(await resolveMailbox(sender.mailbox), parsePhotosLink(c.photosLink?.url), c.customerEmail, { expected: c.photosLink?.count ?? 0, ...opts });
}

async function siteImage(url: string): Promise<Buffer> {
  const u = new URL(url);
  // As ligações vêm do Shopify, nunca do ecrã. Só se descarrega de lá.
  if (u.protocol !== "https:" || u.hostname !== "cdn.shopify.com") throw new Error("A imagem do site não está no Shopify.");
  u.searchParams.set("width", "1600");
  const res = await fetch(u, { cache: "no-store", redirect: "error", signal: AbortSignal.timeout(20_000) });
  const jpg = res.ok ? await photoToJpeg(Buffer.from(await res.arrayBuffer()), { type: res.headers.get("content-type"), maxPx: 1600, quality: 85 }) : null;
  if (!jpg) throw new Error("Não foi possível abrir a imagem do nosso site.");
  return jpg.data;
}

/**
 * As imagens da disputa: primeiro as do site, depois as do cliente que ele escolheu (hash do anexo, ou id de uma
 * fotografia guardada na app). Uma que falte trava tudo: depois de aberta já não se junta nenhuma.
 */
export async function disputeImages(c: CompareCase, siteUrls: string[], photoIds: string[]): Promise<Buffer[]> {
  const out = await Promise.all(siteUrls.map(siteImage));
  const saved = photoIds.filter((id) => /^[0-9a-f]{24}$/.test(id));
  const mailed = photoIds.filter((id) => !saved.includes(id));
  const byId = new Map<string, Buffer>();
  for (const d of saved.length ? await CsCaseImage.find({ _id: { $in: saved }, caseId: c._id, purpose: { $ne: "resposta" } }) : []) {
    byId.set(String(d._id), d.data as Buffer);
  }
  if (mailed.length) {
    const add = async (all: boolean) => {
      for (const p of (await loadClientPhotos(c, { all, maxPx: 2000 })).photos) {
        if (p.dataUrl) byId.set(p.hash, Buffer.from(p.dataUrl.slice(p.dataUrl.indexOf(",") + 1), "base64"));
      }
    };
    await add(false);
    if (mailed.some((h) => !byId.has(h))) await add(true);
  }
  for (const id of photoIds) {
    const b = byId.get(id);
    if (!b) throw new Error("Uma das fotografias escolhidas já não está no email. Feche e volte a abrir a comparação.");
    out.push(b);
  }
  return out;
}
