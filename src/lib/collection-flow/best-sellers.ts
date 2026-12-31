import "server-only";
import mongoose from "mongoose";
import { z } from "zod";
import type { CurrentUser } from "@/lib/auth";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { newSourceLink } from "@/lib/collection-build/service";
import { parseSourceLink } from "@/lib/collection-build/source-links";
import { tagSchema } from "@/lib/collection-build/tag";
import { bestSellerProblem } from "@/lib/collection-flow/best-sellers-core";
import { syncPieces } from "@/lib/collection-flow/pieces";
import { connectToDatabase } from "@/lib/db";
import { foundBy } from "@/lib/radar/core";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CompetitorStore } from "@/models/CompetitorStore";
import { ResearchItem } from "@/models/ResearchItem";
import { Store } from "@/models/Store";

/** «Criar com best sellers»: junta 2 a 4 peças de um concorrente numa coleção nova com aprovação. */
export async function createFromBestSellers(user: CurrentUser, i: { competitorId: string; storeId: string; links: string[]; tag: string; title: string }): Promise<{ buildId: string; warning: string }> {
  if (!canApprove(user, i.storeId)) throw new Error(NO_APPROVAL);
  if (!mongoose.isValidObjectId(i.competitorId)) throw new Error("Concorrente não encontrado.");
  await connectToDatabase();
  const [competitor, store] = await Promise.all([
    CompetitorStore.findOne({ _id: i.competitorId, workspaceId: user.workspaceId, deletedAt: null }).lean(),
    Store.findOne({ _id: i.storeId, workspaceId: user.workspaceId, deletedAt: null }).select("_id").lean(),
  ]);
  if (!competitor) throw new Error("Concorrente não encontrado.");
  if (!store) throw new Error("Loja não encontrada.");
  const links = [...new Set(i.links.map((l) => l.trim()).filter(Boolean))];
  const items = links.map((l) => ({ link: l, kind: parseSourceLink(l)?.kind ?? null, brand: competitor.bestSellerItems.some((b) => b.link === l && b.brand) }));
  const bad = bestSellerProblem(items);
  if (bad) throw new Error(bad);
  const tag = tagSchema.parse(i.tag);
  const title = z.string().trim().min(1, "Escreva o nome da coleção.").max(120).parse(i.title);
  // «Found by Claude» só (ou outro assistente) nas peças que ele encontrou, não nas coladas à mão.
  const found = links.every((l) => competitor.bestSellerItems.some((b) => b.link === l));
  const tags = found ? [foundBy(competitor.dataBy ?? "")] : [];
  const build = await CollectionBuild.create({
    workspaceId: user.workspaceId, tag, title, storeId: store._id, sources: links.map(newSourceLink), approvalFlow: true, flowTags: tags, importStoresChosen: true, importStoreIds: [], createdBy: user.id,
  });
  await ResearchItem.create({ workspaceId: user.workspaceId, kind: "collection", name: title, storeLink: competitor.competitorLink, market: String(competitor.country ?? ""), researchedAt: new Date(), status: "shortlist", tags, buildId: build._id, createdBy: user.id });
  // Se uma ligação não abrir, a coleção fica criada e lê-se outra vez na Montagem.
  const { errors } = await syncPieces(String(build._id), user.workspaceId).catch((e) => ({ errors: [e instanceof Error ? e.message : "As peças não foram lidas."] }));
  return { buildId: String(build._id), warning: errors[0] ?? "" };
}
