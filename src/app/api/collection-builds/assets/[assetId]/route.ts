import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { MAX_IMAGE_BYTES, safeImageName, uploadImageToStore, waitForImage } from "@/lib/collection-build/assets";
import { adminGqlFor } from "@/lib/collection-build/shopify-admin";
import { fileVersion } from "@/lib/collection-build/creatives";
import { roleRank } from "@/lib/rbac";
import { canAccessStore } from "@/lib/store-access";
import { smallImageUrl } from "@/lib/collection-build/source-fetch";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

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
          // Só se o ficheiro ainda for este: pode ter sido substituído entretanto.
          await CollectionBuildAsset.updateOne(
            { _id: asset._id, fileId: asset.fileId },
            { $set: { url: ready.url, width: ready.width, height: ready.height } },
          );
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

/**
 * Substitui o ficheiro da imagem e mantém tudo o que já foi marcado: escolha,
 * best seller, WinningHunter, comentário e posição. O ficheiro anterior fica
 * nos Ficheiros da loja e registado em `previousFiles`.
 */
export async function PUT(request: Request, ctx: { params: Promise<{ assetId: string }> }) {
  try {
    const user = await requireUser();
    if (roleRank(user.role) < roleRank("editor")) {
      return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
    }
    const { assetId } = await ctx.params;
    if (!mongoose.isValidObjectId(assetId)) return NextResponse.json({ error: "Imagem inválida." }, { status: 400 });
    await connectToDatabase();
    const asset = await CollectionBuildAsset.findOne({
      _id: assetId,
      workspaceId: user.workspaceId,
      deletedAt: null,
    }).lean();
    if (!asset) return NextResponse.json({ error: "Imagem não encontrada." }, { status: 404 });
    const build = await CollectionBuild.findOne({
      _id: asset.buildId,
      workspaceId: user.workspaceId,
      deletedAt: null,
    }).lean();
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) {
      return NextResponse.json({ error: "Montagem não encontrada." }, { status: 404 });
    }
    const store = await Store.findOne({ _id: build.storeId, deletedAt: null }).lean();
    if (!store) return NextResponse.json({ error: "Loja principal não encontrada." }, { status: 404 });

    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      return NextResponse.json({ error: "Só imagens JPG, PNG, WEBP ou GIF." }, { status: 400 });
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    }
    const filename = safeImageName(`${build.tag}-substituta-${file.name}`, `${build.tag}-substituta`);
    const up = await uploadImageToStore(store as never, {
      bytes: Buffer.from(await file.arrayBuffer()),
      filename,
      contentType: file.type,
    });
    // Só os dados do ficheiro: o que for marcado durante o envio não se perde.
    // O filtro por fileId evita que duas substituições ao mesmo tempo se sobreponham.
    const r = await CollectionBuildAsset.updateOne(
      { _id: asset._id, fileId: asset.fileId, deletedAt: null },
      {
        $set: {
          fileId: up.fileId,
          url: up.url,
          width: up.width,
          height: up.height,
          size: file.size,
          contentType: file.type,
          originalName: file.name,
        },
        $push: {
          previousFiles: {
            fileId: asset.fileId,
            url: asset.url,
            originalName: asset.originalName,
            contentType: asset.contentType,
            size: asset.size,
            width: asset.width,
            height: asset.height,
            replacedAt: new Date(),
          },
        },
      },
    );
    if (!r.matchedCount) {
      return NextResponse.json({ error: "A imagem mudou entretanto. Atualize a página e tente de novo." }, { status: 409 });
    }
    return NextResponse.json({
      ok: true,
      file: {
        version: fileVersion(up.fileId),
        originalName: file.name,
        size: file.size,
        width: up.width,
        height: up.height,
      },
    });
  } catch (e) {
    if (e instanceof Error && !("status" in e)) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
    return authErrorResponse(e);
  }
}
