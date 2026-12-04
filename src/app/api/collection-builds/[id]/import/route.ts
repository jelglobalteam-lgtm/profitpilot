import { NextResponse } from "next/server";
import mongoose from "mongoose";
import { authErrorResponse, requireUser } from "@/lib/require-auth";
import { connectToDatabase } from "@/lib/db";
import { roleRank } from "@/lib/rbac";
import { canAccessStore } from "@/lib/store-access";
import { CollectionBuild } from "@/models/CollectionBuild";
import { importStep } from "@/lib/collection-build/direct-import";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

/**
 * Um passo da importação direta (o navegador chama outra vez enquanto
 * `more` for true). O estado fica guardado: se um pedido cair, continua.
 */
export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    const user = await requireUser();
    if (roleRank(user.role) < roleRank("editor")) {
      return NextResponse.json({ error: "Sem permissão." }, { status: 403 });
    }
    const { id } = await ctx.params;
    if (!mongoose.isValidObjectId(id)) return NextResponse.json({ error: "Montagem inválida." }, { status: 400 });
    await connectToDatabase();
    const build = await CollectionBuild.findOne({ _id: id, workspaceId: user.workspaceId, deletedAt: null })
      .select("storeId")
      .lean();
    if (!build || !canAccessStore(user.storeAccess, String(build.storeId))) {
      return NextResponse.json({ error: "Montagem não encontrada." }, { status: 404 });
    }
    const body = (await request.json().catch(() => ({}))) as { runId?: string };
    const runId = String(body.runId ?? "").slice(0, 64) || "sem-id";
    const progress = await importStep(id, String(user.workspaceId), runId, (storeId) =>
      canAccessStore(user.storeAccess, storeId),
    );
    return NextResponse.json({ ok: true, ...progress });
  } catch (e) {
    if (e instanceof Error && !("status" in e)) {
      return NextResponse.json({ error: e.message }, { status: 500 });
    }
    return authErrorResponse(e);
  }
}
