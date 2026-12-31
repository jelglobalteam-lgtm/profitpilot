import { NextResponse } from "next/server";
import { MAX_IMAGE_BYTES } from "@/lib/collection-build/assets";
import { imageType } from "@/lib/collection-flow/image-core";
import { attachImage, loadAutoImage } from "@/lib/radar/suggestions";
import { AuthError, authErrorResponse, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/** A imagem que veio sozinha do anúncio, enquanto a sugestão espera. */
export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const image = await loadAutoImage(user, (await ctx.params).id);
    if (!image) return NextResponse.json({ error: "Imagem não encontrada." }, { status: 404 });
    return new NextResponse(new Uint8Array(image.bytes), { headers: { "Content-Type": image.contentType, "Cache-Control": "private, max-age=300", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}

/** A imagem que quem aprova guardou do anúncio, já reduzida no navegador para no máximo 1 MB. */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const { id } = await ctx.params;
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    const bytes = Buffer.from(await file.arrayBuffer());
    const type = imageType(bytes);
    if (!type) return NextResponse.json({ error: "Só imagens JPG, PNG, WEBP ou GIF." }, { status: 400 });
    await attachImage(user, id, String(form.get("storeId") ?? ""), { bytes, name: file.name, type });
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && !(e instanceof AuthError)) return NextResponse.json({ error: e.message }, { status: 400 });
    return authErrorResponse(e);
  }
}
