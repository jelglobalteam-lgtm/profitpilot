import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { loadCaseTexts } from "@/lib/cs-data";

export const dynamic = "force-dynamic";

/** O texto dos emails que a lista do Atendimento não traz: de um caso (?id=) ou de todos, para a procura, por partes (?page=). Só leitura. */
export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const id = params.get("id");
    const page = Number(params.get("page") ?? 0);
    if ((id !== null && !mongoose.isValidObjectId(id)) || !Number.isInteger(page) || page < 0 || page > 50) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    return NextResponse.json({ texts: await loadCaseTexts(user.workspaceId, id ?? undefined, id ? 0 : page) }, { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}
