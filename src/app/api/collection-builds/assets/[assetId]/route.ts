import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { waitForImage } from "@/lib/collection-build/assets";
import { adminGqlFor } from "@/lib/collection-build/shopify-admin";
import { smallImageUrl } from "@/lib/collection-build/source-fetch";

export const dynamic = "force-dynamic";

/** Serve a imagem (miniatura com ?w=400, original sem parâmetro) para a grelha e para o zip. */
export async function GET(request: Request, ctx: { params: Promise<{ assetId: string }> }) {
  try {
    const user = await requireUser();
    const { assetId } = await ctx.params;
    if (!mongoose.isValidObjectId(assetId)) return NextResponse.json({ error: "Imagem inválida." }, { status: 400 });
    await connectToDatabase();
    const asset = await CollectionBuildAsset.findOne({ _id: assetId, workspaceId: user.workspaceId });
    if (!asset) return NextResponse.json({ error: "Imagem não encontrada." }, { status: 404 });
    if (!asset.url) {
      const build = await CollectionBuild.findById(asset.buildId).lean();
      const store = build ? await Store.findById(build.storeId).lean() : null;
      if (store) {
        const ready = await waitForImage(adminGqlFor(store as never), asset.fileId, 3);
        if (ready.url) {
          asset.url = ready.url;
          asset.width = ready.width;
          asset.height = ready.height;
          await asset.save();
        }
      }
      if (!asset.url) return NextResponse.json({ error: "A imagem ainda está a ser processada." }, { status: 404 });
    }
    const w = Number(new URL(request.url).searchParams.get("w") ?? 0);
    const src = w > 0 ? smallImageUrl(asset.url, Math.min(1200, w)) : asset.url;
    const res = await fetch(src, { cache: "no-store" });
    if (!res.ok) return NextResponse.json({ error: "Imagem indisponível." }, { status: 502 });
    return new Response(await res.arrayBuffer(), {
      headers: {
        "Content-Type": res.headers.get("content-type") ?? asset.contentType,
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch (e) {
    return authErrorResponse(e);
  }
}
