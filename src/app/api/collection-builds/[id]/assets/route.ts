import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { Store } from "@/models/Store";
import { CollectionBuild } from "@/models/CollectionBuild";
import { CollectionBuildAsset } from "@/models/CollectionBuildAsset";
import { MAX_IMAGE_BYTES, safeImageName, uploadImageToStore } from "@/lib/collection-build/assets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Recebe uma imagem (criativo ou referência) já reduzida no navegador para
 * no máximo 1 MB e guarda-a nos Ficheiros da loja principal.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    if (roleRank(user.role) < roleRank("editor")) {
      return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
    }
    const { id } = await ctx.params;
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Montagem inválida." }, { status: 400 });
    await connectToDatabase();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!build) return NextResponse.json({ error: "Montagem não encontrada." }, { status: 404 });
    const store = await Store.findOne({ _id: build.storeId, deletedAt: null }).lean();
    if (!store) return NextResponse.json({ error: "Loja principal não encontrada." }, { status: 404 });

    const form = await request.formData();
    const file = form.get("file");
    const kind = form.get("kind") === "reference" ? "reference" : "creative";
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      return NextResponse.json({ error: "Só imagens JPG, PNG, WEBP ou GIF." }, { status: 400 });
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    }
    const same = await CollectionBuildAsset.findOne({
      buildId: build._id,
      kind,
      originalName: file.name,
      size: file.size,
      deletedAt: null,
    })
      .select("_id")
      .lean();
    if (same) return NextResponse.json({ ok: true, id: String(same._id), duplicate: true });
    const bytes = Buffer.from(await file.arrayBuffer());
    const count = await CollectionBuildAsset.countDocuments({ buildId: build._id, kind });
    const filename = safeImageName(
      `${build.tag}-${kind === "reference" ? "ref" : "criativo"}-${count + 1}-${file.name}`,
      `${build.tag}-${kind}-${count + 1}`,
    );
    const up = await uploadImageToStore(store as never, { bytes, filename, contentType: file.type });
    const asset = await CollectionBuildAsset.create({
      workspaceId: user.workspaceId,
      buildId: build._id,
      kind,
      originalName: file.name,
      contentType: file.type,
      size: file.size,
      width: up.width,
      height: up.height,
      fileId: up.fileId,
      url: up.url,
      note: typeof form.get("note") === "string" ? String(form.get("note")).slice(0, 1000) : "",
      position: count,
    });
    return NextResponse.json({ ok: true, id: String(asset._id) });
  } catch (e) {
    if (e instanceof Error && !("status" in e)) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
    return authErrorResponse(e);
  }
}
