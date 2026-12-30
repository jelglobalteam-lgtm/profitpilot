import { NextResponse } from "next/server";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { compareCase, loadClientPhotos, loadComparison } from "@/lib/photo-check";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

/**
 * Para comparar as fotografias do cliente com as do site. Só leitura.
 * ?parte=artigos: o que comprou, com as imagens do site e as partes da PrimeFlow.
 * ?parte=fotos: as fotografias dos emails; com &todas=1, também as dos outros emails do mesmo cliente;
 * com &sem=email, só as dos outros (as do email do caso já vieram por /photos).
 */
export async function GET(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    const c = await compareCase((await ctx.params).id, user.workspaceId);
    if (!c) return NextResponse.json({ error: "Caso não encontrado." }, { status: 404 });
    const q = new URL(request.url).searchParams;
    try {
      if (q.get("parte") === "fotos") {
        const r = await loadClientPhotos(c, { all: q.get("todas") === "1", skipOwn: q.get("sem") === "email", fast: true });
        const photos = r.photos.flatMap((p) => (p.dataUrl ? [{ id: p.hash, name: p.name, src: p.dataUrl, older: !!p.older }] : []));
        return NextResponse.json({ photos, unreadable: r.photos.length - photos.length, fromOthers: r.fromOthers, pdfs: r.pdfs }, { headers: { "Cache-Control": "private, no-store" } });
      }
      const { items, others, partsError } = await loadComparison(c);
      return NextResponse.json({ items, others, partsError }, { headers: { "Cache-Control": "private, no-store" } });
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "Não foi possível carregar." }, { status: 502 });
    }
  } catch (e) {
    return authErrorResponse(e);
  }
}
