import { NextResponse } from "next/server";
import { buildStoreBerAnalysis } from "@/lib/ber-analysis";
import { periodQueryFromSearchParams } from "@/lib/period";
import {
  authErrorResponse,
  requireUser,
  requireWorkspaceStore,
} from "@/lib/require-auth";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const storeId = params.get("store");
    if (!storeId) {
      return NextResponse.json({ error: "Loja em falta." }, { status: 400 });
    }
    await requireWorkspaceStore(user, storeId, { activeOnly: true });

    const periodParams = new URLSearchParams(periodQueryFromSearchParams(params));
    const data = await buildStoreBerAnalysis(user.workspaceId, storeId, {
      period: periodParams.get("period"),
      from: periodParams.get("from"),
      to: periodParams.get("to"),
      dates: periodParams.get("dates"),
    });
    if (!data) {
      return NextResponse.json({ error: "Loja não encontrada." }, { status: 404 });
    }

    return NextResponse.json(data, {
      headers: { "Cache-Control": "private, no-store" },
    });
  } catch (e) {
    return authErrorResponse(e);
  }
}
