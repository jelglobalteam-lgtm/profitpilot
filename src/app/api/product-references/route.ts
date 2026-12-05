import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { canAccessStore } from "@/lib/store-access";
import { Store } from "@/models/Store";
import { ProductReference } from "@/models/ProductReference";
import { MAX_IMAGE_BYTES, safeImageName, uploadImageToStore } from "@/lib/collection-build/assets";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Guarda uma referência de produto (já reduzida no navegador a 1 MB) nos Ficheiros da loja. */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    if (roleRank(user.role) < roleRank("editor")) {
      return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
    }
    const form = await request.formData();
    const storeId = String(form.get("storeId") ?? "");
    const file = form.get("file");
    if (!mongoose.isValidObjectId(storeId) || !canAccessStore(user.storeAccess, storeId)) {
      return NextResponse.json({ error: "Loja inválida." }, { status: 400 });
    }
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (!/^image\/(jpeg|png|webp|gif)$/.test(file.type)) {
      return NextResponse.json({ error: "Só imagens JPG, PNG, WEBP ou GIF." }, { status: 400 });
    }
    if (file.size > MAX_IMAGE_BYTES) {
      return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    }
    await connectToDatabase();
    const store = await Store.findOne({ _id: storeId, workspaceId: user.workspaceId, deletedAt: null }).lean();
    if (!store) return NextResponse.json({ error: "Loja não encontrada." }, { status: 404 });

    const bytes = Buffer.from(await file.arrayBuffer());
    const filename = safeImageName(`referencia-produto-${Date.now()}-${file.name}`, `referencia-produto-${Date.now()}`);
    const up = await uploadImageToStore(store as never, { bytes, filename, contentType: file.type });
    const ref = await ProductReference.create({
      workspaceId: user.workspaceId,
      storeId,
      originalName: file.name,
      contentType: file.type,
      size: file.size,
      width: up.width,
      height: up.height,
      fileId: up.fileId,
      url: up.url,
    });
    return NextResponse.json({ ok: true, id: String(ref._id) });
  } catch (e) {
    if (e instanceof Error && !("status" in e)) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
    return authErrorResponse(e);
  }
}
