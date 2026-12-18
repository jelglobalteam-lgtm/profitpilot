import { NextResponse } from "next/server";
import { z } from "zod";
import { indexCatalogStep } from "@/lib/ber-pricing";
import { authErrorResponse, requireRole, requireStoreAccess, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

const schema = z.object({
  storeId: z.string().min(1),
  run: z.string().min(6).max(40),
  cursor: z.string().max(400).nullable(),
});

/** Lê uma página do catálogo de uma loja (a página chama até acabar). */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, ["owner", "admin", "editor"]);
    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    requireStoreAccess(user, parsed.data.storeId);
    try {
      return NextResponse.json(await indexCatalogStep(user, parsed.data));
    } catch (e) {
      return NextResponse.json({ error: e instanceof Error ? e.message : "Não foi possível ler o catálogo." }, { status: 502 });
    }
  } catch (e) {
    return authErrorResponse(e);
  }
}
