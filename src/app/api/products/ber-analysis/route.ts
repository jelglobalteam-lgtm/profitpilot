import { NextResponse } from "next/server";
import { syncAdSpendIfDue } from "@/lib/ad-intraday-sync";
import { buildStoreBerAnalysis } from "@/lib/ber-analysis";
import { periodQueryFromSearchParams } from "@/lib/period";
import {
  authErrorResponse,
  requireRole,
  requireUser,
  requireWorkspaceStore,
} from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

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

/** Traz o gasto em anúncios de hoje (com o intervalo mínimo da conta). */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, ["owner", "admin", "editor"]);
    const { store } = (await request.json().catch(() => ({}))) as { store?: string };
    if (!store) {
      return NextResponse.json({ error: "Loja em falta." }, { status: 400 });
    }
    await requireWorkspaceStore(user, store, { activeOnly: true });
    return NextResponse.json(await syncAdSpendIfDue(store, user.workspaceId));
  } catch (e) {
    return authErrorResponse(e);
  }
}
