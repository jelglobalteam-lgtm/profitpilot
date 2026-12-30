import { NextResponse } from "next/server";
import { MAX_IMAGE_BYTES } from "@/lib/collection-build/assets";
import { deliverByHand } from "@/lib/collection-flow/jobs";
import { AuthError, authErrorResponse, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** Imagem feita no Gemini por uma pessoa, para um pedido que ela está a tratar. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const file = (await request.formData()).get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    await deliverByHand(user, id, { bytes: Buffer.from(await file.arrayBuffer()), name: file.name });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && !(e instanceof AuthError)) return NextResponse.json({ error: e.message }, { status: 400 });
    return authErrorResponse(e);
  }
}
