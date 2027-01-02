"use server";

import { after } from "next/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { getCurrentUser, type CurrentUser } from "@/lib/auth";
import { revokePackage, sendPackage, type SendInput } from "@/lib/collection-flow/agency";
import { approvableBuild } from "@/lib/collection-flow/access";
import { createFromBestSellers } from "@/lib/collection-flow/best-sellers";
import { cancelJob, finishByHand, requestCorrection, requestCreatives, takeByHand, type CreativeRequest } from "@/lib/collection-flow/jobs";
import { switchToManual } from "@/lib/collection-flow/manual";
import { loadPause } from "@/lib/automation-pause";
import { eurToStore } from "@/lib/ber-pricing-core";
import { runImportInBackground } from "@/lib/collection-build/import-runner";
import { approvePublication, raisePrices, readPublication, resumePublication } from "@/lib/collection-flow/publish";
import { floorPrice } from "@/lib/collection-flow/publish-core";
import { prepareImport } from "@/lib/radar/approved";
import { BuildPiece } from "@/models/BuildPiece";
import { CollectionBuild } from "@/models/CollectionBuild";
import { addPieces, decideQuote, removePhoto, removePiece, syncPieces } from "@/lib/collection-flow/pieces";

/** O que se mostra antes do sim final: lido agora na loja. */
export type PublicationPreview = {
  digest: string; problems: string[]; currency: string; collection: string; pageUrl: string; belowFloor: boolean; check: { result: string; note: string; current: boolean } | null;
  products: { id: string; title: string; text: string; seoTitle: string; image: string; previewUrl: string; photos: number; options: string; price: number; priceMax: number; compareAt: number | null; costEur: number | null; floor: number | null; margin: number | null; live: boolean }[];
};

export type FlowResult = { ok?: boolean; error?: string };

async function run<T extends object>(work: (user: CurrentUser) => Promise<T | void>): Promise<FlowResult & Partial<T>> {
  const user = await getCurrentUser();
  if (!user) redirect("/login");
  try {
    const out = await work(user);
    revalidatePath("/operacao/montagem", "layout");
    return { ok: true, ...(out ?? {}) } as FlowResult & Partial<T>;
  } catch (e) {
    const issue = (e as { issues?: { message?: string }[] }).issues?.[0]?.message;
    return { error: issue ?? (e instanceof Error ? e.message : "Erro inesperado.") } as FlowResult & Partial<T>;
  }
}

const list = (v: unknown) => (Array.isArray(v) ? v.map(String).slice(0, 100) : []);

export async function readPiecesAction(buildId: string): Promise<FlowResult> {
  return run(async (user) => {
    await approvableBuild(user, String(buildId));
    const { errors } = await syncPieces(String(buildId), user.workspaceId);
    if (errors.length) throw new Error(errors[0]);
  });
}
export async function addPiecesAction(buildId: string, keys: string[]): Promise<FlowResult> {
  return run((user) => addPieces(user, String(buildId), list(keys)));
}
export async function removePieceAction(pieceId: string): Promise<FlowResult> {
  return run((user) => removePiece(user, String(pieceId)));
}
export async function decideQuoteAction(pieceId: string, costEur: number | null): Promise<FlowResult> {
  return run((user) => decideQuote(user, String(pieceId), costEur == null ? null : Number(costEur)));
}
export async function removePhotoAction(pieceId: string, photoId: string): Promise<FlowResult> {
  return run((user) => removePhoto(user, String(pieceId), String(photoId)));
}
export async function requestCreativesAction(r: CreativeRequest): Promise<FlowResult> {
  return run((user) =>
    requestCreatives(user, { buildId: String(r.buildId), pieceIds: list(r.pieceIds), referenceAssetId: String(r.referenceAssetId ?? ""), formats: list(r.formats), count: Number(r.count), style: String(r.style ?? ""), note: String(r.note ?? "") }),
  );
}
export async function requestCorrectionAction(assetId: string, note: string): Promise<FlowResult> {
  return run((user) => requestCorrection(user, String(assetId), String(note ?? "")));
}
export async function jobAction(jobId: string, what: "cancel" | "take" | "finish"): Promise<FlowResult> {
  return run((user) => (what === "cancel" ? cancelJob : what === "take" ? takeByHand : finishByHand)(user, String(jobId)));
}
export async function bestSellersAction(i: { competitorId: string; storeId: string; links: string[]; tag: string; title: string }): Promise<FlowResult & { buildId?: string; warning?: string }> {
  return run((user) => createFromBestSellers(user, { competitorId: String(i.competitorId), storeId: String(i.storeId), links: list(i.links), tag: String(i.tag), title: String(i.title) }));
}

export async function switchToManualAction(buildId: string): Promise<FlowResult> {
  return run((user) => switchToManual(user, String(buildId)));
}

async function startDrafts(user: CurrentUser, buildId: string): Promise<void> {
  const b = await approvableBuild(user, buildId);
  if (b.publication) throw new Error("Esta coleção já teve o sim final.");
  if ((await loadPause()).paused) throw new Error("Está tudo parado. Retome nas Definições.");
  if (!(await BuildPiece.exists({ buildId: b._id }))) throw new Error("Escolha primeiro as peças.");
  if (!b.importSourcePhotos && await BuildPiece.exists({ buildId: b._id, "photos.0": { $exists: false } })) throw new Error("Há peças sem fotografias do fornecedor.");
  await CollectionBuild.updateOne({ _id: b._id, importConfirmedAt: null }, { $set: { importConfirmedAt: new Date() } });
  after(() => runImportInBackground(String(b._id)).then(() => undefined));
}

export async function createDraftsAction(buildId: string): Promise<FlowResult> {
  return run((user) => startDrafts(user, String(buildId)));
}

/** «Importar a coleção», nas sugestões aprovadas: junta as peças e cria os rascunhos com as regras da Montagem. */
export async function importApprovedAction(suggestionId: string): Promise<FlowResult & { buildId?: string }> {
  return run(async (user) => {
    if ((await loadPause()).paused) throw new Error("Está tudo parado. Retome nas Definições.");
    const { buildId } = await prepareImport(user, String(suggestionId));
    await startDrafts(user, buildId);
    revalidatePath("/pesquisa");
    return { buildId };
  });
}

const plain = (html: string) => html.replace(/<(br|\/p|\/li|\/h\d)[^>]*>/gi, "\n").replace(/<[^>]+>/g, " ").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/[ \t]+/g, " ").replace(/\n\s*\n+/g, "\n").trim();

export async function publicationPreviewAction(buildId: string): Promise<FlowResult & { preview?: PublicationPreview }> {
  return run(async (user) => {
    const b = await approvableBuild(user, String(buildId));
    const r = await readPublication(b);
    const check = b.draftCheck as { result?: string; note?: string; digest?: string } | null;
    const products = r.content.products.map((p) => {
      const prices = p.variants.map((v) => v.price);
      const price = prices.length ? Math.min(...prices) : 0;
      const floor = p.costEur == null ? null : floorPrice(p.costEur, r.rules);
      const x = r.extra[p.id];
      return {
        id: p.id, title: p.title, text: plain(p.descriptionHtml), seoTitle: p.seoTitle, image: x?.image ?? "", previewUrl: x?.liveUrl || x?.previewUrl || "", photos: p.media.length,
        options: p.options.filter((o) => !/^default title$/i.test(o.values[0] ?? "")).map((o) => `${o.name}: ${o.values.join(", ")}`).join(" · "),
        price, priceMax: prices.length ? Math.max(...prices) : 0, compareAt: p.variants[0]?.compareAt ?? null, costEur: p.costEur, floor,
        margin: p.costEur == null ? null : Math.round((price - eurToStore(p.costEur + r.rules.feeEur, r.rules.currency)) * 100) / 100, live: p.status === "ACTIVE",
      };
    });
    return {
      preview: {
        digest: r.digest, problems: r.problems, currency: r.rules.currency, collection: r.content.collection?.title ?? "", pageUrl: r.pageUrl, products, belowFloor: products.some((p) => !p.live && p.floor != null && p.price < p.floor),
        check: check?.result ? { result: check.result, note: check.note ?? "", current: check.digest === r.digest } : null,
      },
    };
  });
}
export async function raisePricesAction(buildId: string): Promise<FlowResult> {
  return run((user) => raisePrices(user, String(buildId)));
}
export async function approvePublicationAction(buildId: string, digest: string): Promise<FlowResult> {
  return run((user) => approvePublication(user, String(buildId), String(digest)));
}
export async function resumePublicationAction(buildId: string): Promise<FlowResult> {
  return run((user) => resumePublication(user, String(buildId)));
}
export async function sendPackageAction(i: SendInput): Promise<FlowResult> {
  return run((user) => sendPackage(user, { buildId: String(i.buildId), countries: list(i.countries), headlines: list(i.headlines), descriptions: list(i.descriptions) }));
}
export async function revokePackageAction(buildId: string): Promise<FlowResult> {
  return run((user) => revokePackage(user, String(buildId)));
}
