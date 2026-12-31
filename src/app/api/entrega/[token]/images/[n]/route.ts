import { NextResponse } from "next/server";
import { openPackage } from "@/lib/collection-flow/agency-link";

export const dynamic = "force-dynamic";

/** Uma imagem do pacote, pela posição. Só enquanto a ligação estiver aberta. */
export async function GET(_request: Request, ctx: { params: Promise<{ token: string; n: string }> }) {
  const { token, n } = await ctx.params;
  const p = await openPackage(token);
  const image = /^\d{1,2}$/.test(n) ? p?.images[Number(n)] : undefined;
  if (!image?.url) return NextResponse.json({ error: "Not found." }, { status: 404 });
  const res = await fetch(image.url, { cache: "no-store" }).catch(() => null);
  if (!res?.ok) return NextResponse.json({ error: "Image unavailable." }, { status: 502 });
  // O tipo é o que foi aprovado, e não o que a resposta disser.
  return new Response(await res.arrayBuffer(), { headers: { "Content-Type": image.contentType === "image/png" ? "image/png" : "image/jpeg", "Cache-Control": "private, max-age=3600", "X-Content-Type-Options": "nosniff" } });
}
