import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { Store } from "@/models/Store";
import { ProductReference } from "@/models/ProductReference";
import { waitForImage } from "@/lib/collection-build/assets";
import { adminGqlFor } from "@/lib/collection-build/shopify-admin";
import { smallImageUrl } from "@/lib/collection-build/source-fetch";

export const dynamic = "force-dynamic";

/** Serve a referência (miniatura com ?w=400, original sem parâmetro). */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Imagem inválida." }, { status: 400 });
    await connectToDatabase();
    const ref = await ProductReference.findOne({ _id: id, workspaceId: user.workspaceId });
    if (!ref) return NextResponse.json({ error: "Imagem não encontrada." }, { status: 404 });
    if (!ref.url) {
      const store = await Store.findById(ref.storeId).lean();
      if (store) {
        const ready = await waitForImage(adminGqlFor(store as never), ref.fileId, 3);
        if (ready.url) {
          ref.url = ready.url;
          ref.width = ready.width;
          ref.height = ready.height;
          await ref.save();
        }
      }
      if (!ref.url) return NextResponse.json({ error: "A imagem ainda está a ser processada." }, { status: 404 });
    }
    const w = Number(new URL(request.url).searchParams.get("w") ?? 0);
    const src = w > 0 ? smallImageUrl(ref.url, Math.min(1200, w)) : ref.url;
    const res = await fetch(src, { cache: "no-store" });
    if (!res.ok) return NextResponse.json({ error: "Imagem indisponível." }, { status: 502 });
    return new Response(await res.arrayBuffer(), {
      headers: {
        "Content-Type": res.headers.get("content-type") ?? ref.contentType,
        "Cache-Control": "private, max-age=86400",
      },
    });
  } catch (e) {
    return authErrorResponse(e);
  }
}
