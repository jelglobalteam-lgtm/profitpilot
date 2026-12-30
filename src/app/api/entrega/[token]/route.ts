import { NextResponse } from "next/server";
import { markPackage } from "@/lib/collection-flow/agency-link";

export const dynamic = "force-dynamic";

/** «Received» e «Campaign live», carregados pela agência. Só por POST: as pré-visualizações do WhatsApp abrem a página sozinhas. */
export async function POST(request: Request, ctx: { params: Promise<{ token: string }> }) {
  const { token } = await ctx.params;
  const body = (await request.json().catch(() => null)) as { action?: unknown } | null;
  if (body?.action !== "received" && body?.action !== "live") return NextResponse.json({ error: "Unknown action." }, { status: 400 });
  const ok = await markPackage(token, body.action);
  return NextResponse.json(ok ? { ok } : { error: "This link is no longer available." }, { status: ok ? 200 : 404, headers: { "Cache-Control": "no-store" } });
}
