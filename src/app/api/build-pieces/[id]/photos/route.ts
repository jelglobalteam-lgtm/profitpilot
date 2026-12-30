import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { MAX_IMAGE_BYTES, waitForImage } from "@/lib/collection-build/assets";
import { adminGqlFor } from "@/lib/collection-build/shopify-admin";
import { smallImageUrl } from "@/lib/collection-build/source-fetch";
import { mainStore } from "@/lib/collection-flow/access";
import { addPhoto } from "@/lib/collection-flow/pieces";
import { connectToDatabase } from "@/lib/db";
import { AuthError, authErrorResponse, requireUser } from "@/lib/require-auth";
import { canAccessStore } from "@/lib/store-access";
import { BuildPiece } from "@/models/BuildPiece";
import { CollectionBuild } from "@/models/CollectionBuild";

export const dynamic = "force-dynamic";
export const maxDuration = 60;
type Ctx = { params: Promise<{ id: string }> };

/** Fotografia do fornecedor (?photo=<id>, com ?w= para a miniatura). */
export async function GET(request: Request, ctx: Ctx) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const q = new URL(request.url).searchParams;
    await connectToDatabase();
    const piece = mongoose.isValidObjectId(id) ? await BuildPiece.findOne({ _id: id, workspaceId: user.workspaceId }).lean() : null;
    const photo = piece?.photos.find((p) => String(p._id) === q.get("photo"));
    const build = piece && photo ? await CollectionBuild.findById(piece.buildId).lean() : null;
    if (!piece || !photo?.fileId || !build || !canAccessStore(user.storeAccess, String(build.storeId))) return NextResponse.json({ error: "Fotografia não encontrada." }, { status: 404 });
    let url = photo.url ?? "";
    if (!url) {
      url = (await waitForImage(adminGqlFor((await mainStore(build)) as never), photo.fileId, 3)).url;
      if (!url) return NextResponse.json({ error: "A fotografia ainda está a ser processada." }, { status: 404 });
      await BuildPiece.updateOne({ _id: piece._id, "photos._id": photo._id }, { $set: { "photos.$.url": url } });
    }
    const w = Number(q.get("w") ?? 0);
    const res = await fetch(w > 0 ? smallImageUrl(url, Math.min(1200, w)) : url, { cache: "no-store" });
    if (!res.ok) return NextResponse.json({ error: "Fotografia indisponível." }, { status: 502 });
    return new Response(await res.arrayBuffer(), { headers: { "Content-Type": res.headers.get("content-type") ?? "image/jpeg", "Cache-Control": "private, max-age=86400" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}

export async function POST(request: Request, ctx: Ctx) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    await addPhoto(user, id, { bytes: Buffer.from(await file.arrayBuffer()), name: file.name });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && !(e instanceof AuthError)) return NextResponse.json({ error: e.message }, { status: 400 });
    return authErrorResponse(e);
  }
}
