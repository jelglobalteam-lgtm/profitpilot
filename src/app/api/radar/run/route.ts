import { NextResponse, after } from "next/server";
import mongoose from "mongoose";
import { z } from "zod";
import { NO_APPROVAL, canApprove } from "@/lib/collection-approval";
import { executeRun, reserveRun } from "@/lib/radar/run";
import { AuthError, authErrorResponse, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const schema = z.object({ kind: z.enum(["tudo", "pais", "palavra", "concorrente", "metodo"]), value: z.string().trim().max(60).default(""), label: z.string().trim().max(120).default("") });

/** «Pesquisar agora»: reserva a pesquisa, responde logo e continua no servidor. */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    if (!canApprove(user)) throw new AuthError(403, NO_APPROVAL);
    const scope = schema.safeParse(await request.json().catch(() => null));
    if (!scope.success) return NextResponse.json({ error: "Pedido inválido." }, { status: 400 });
    const r = await reserveRun({ workspaceId: new mongoose.Types.ObjectId(user.workspaceId), trigger: "botao", scope: scope.data, by: { id: user.id, name: user.name } });
    if (!r.ok) return NextResponse.json({ error: r.error }, { status: 409 });
    after(() => executeRun(r.id));
    return NextResponse.json({ ok: true, id: String(r.id) }, { status: 202 });
  } catch (e) {
    return authErrorResponse(e);
  }
}
