import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { revertPriceChange } from "@/lib/ber-pricing";
import { authErrorResponse, requireRole, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, ["owner", "admin", "editor"]);
    const { id } = (await request.json().catch(() => ({}))) as { id?: string };
    if (!id || !mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    try {
      return NextResponse.json(await revertPriceChange(user, id));
    } catch (e) {
      return NextResponse.json({ ok: false, message: e instanceof Error ? e.message : "Não foi possível repor o preço." });
    }
  } catch (e) {
    return authErrorResponse(e);
  }
}
