import { NextResponse } from "next/server";
import { syncAdSpendIfDue } from "@/lib/ad-intraday-sync";
import { buildStoreBerAnalysis } from "@/lib/ber-analysis";
import { backfillRemovedLinesForStore } from "@/lib/shopify-sync";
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

/**
 * Traz o gasto em anúncios de hoje (com o intervalo mínimo da conta, salvo `force`)
 * e completa os artigos retirados das encomendas antigas.
 */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, ["owner", "admin", "editor"]);
    const { store, force } = (await request.json().catch(() => ({}))) as { store?: string; force?: boolean };
    if (!store) {
      return NextResponse.json({ error: "Loja em falta." }, { status: 400 });
    }
    await requireWorkspaceStore(user, store, { activeOnly: true });
    const [ads] = await Promise.all([
      syncAdSpendIfDue(store, user.workspaceId, { force: force === true }),
      backfillRemovedLinesForStore(store).catch((e) => console.error("[ber] artigos retirados", e)),
    ]);
    if (force && ads.skippedReason === "quota_paused") {
      return NextResponse.json({ error: "A plataforma de anúncios limitou as leituras. Tente mais tarde." });
    }
    return NextResponse.json(ads);
  } catch (e) {
    return authErrorResponse(e);
  }
}
