import { NextResponse } from "next/server";
import { MAX_IMAGE_BYTES } from "@/lib/collection-build/assets";
import { loadShot, markShot } from "@/lib/page-details/service";
import { AuthError, authErrorResponse, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

/** A captura de ecrã de um pormenor (?id=…). */
export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const shot = await loadShot(user, new URL(request.url).searchParams.get("id") ?? "");
    if (!shot) return NextResponse.json({ error: "Imagem não encontrada." }, { status: 404 });
    return new NextResponse(new Uint8Array(shot), { headers: { "Content-Type": "image/webp", "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}

/** Para as lojas que não deixam abrir a página: uma captura do bloco, já reduzida no navegador. */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    const form = await request.formData();
    const file = form.get("file");
    if (!(file instanceof File)) return NextResponse.json({ error: "Falta a imagem." }, { status: 400 });
    if (file.size > MAX_IMAGE_BYTES) return NextResponse.json({ error: "A imagem tem mais de 1 MB." }, { status: 400 });
    await markShot(user, String(form.get("buildId") ?? ""), String(form.get("productKey") ?? ""), Buffer.from(await file.arrayBuffer()));
    return NextResponse.json({ ok: true });
  } catch (e) {
    if (e instanceof Error && !(e instanceof AuthError)) return NextResponse.json({ error: e.message }, { status: 400 });
    return authErrorResponse(e);
  }
}
