import { NextResponse } from "next/server";
import { z } from "zod";
import { applyPriceChanges, listPriceChanges, loadPricingTable } from "@/lib/ber-pricing";
import { periodQueryFromSearchParams } from "@/lib/period";
import { authErrorResponse, requireRole, requireStoreAccess, requireUser } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 120;

const EDIT_ROLES = ["owner", "admin", "editor"] as const;

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const storeId = params.get("store") || null;
    if (storeId) requireStoreAccess(user, storeId);
    const p = new URLSearchParams(periodQueryFromSearchParams(params));
    const [table, changes] = await Promise.all([
      loadPricingTable(user, {
        storeId,
        period: { period: p.get("period"), from: p.get("from"), to: p.get("to"), dates: p.get("dates") },
      }),
      listPriceChanges(user),
    ]);
    return NextResponse.json(
      { ...table, changes, canEdit: (EDIT_ROLES as readonly string[]).includes(user.role) },
      { headers: { "Cache-Control": "private, no-store" } },
    );
  } catch (e) {
    return authErrorResponse(e);
  }
}

const bodySchema = z.object({
  changes: z
    .array(
      z.object({
        storeId: z.string().min(1),
        productId: z.string().regex(/^gid:\/\/shopify\/Product\/\d+$/),
        price: z.number().min(4.95).max(2000),
      }),
    )
    .min(1)
    .max(40),
});

export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, EDIT_ROLES);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    for (const c of parsed.data.changes) requireStoreAccess(user, c.storeId);
    return NextResponse.json({ results: await applyPriceChanges(user, parsed.data.changes) });
  } catch (e) {
    return authErrorResponse(e);
  }
}
