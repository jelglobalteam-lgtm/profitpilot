import { NextResponse } from "next/server";
import { z } from "zod";
import { applyPriceChanges, listPriceChanges, loadPricingProduct, loadPricingTable } from "@/lib/ber-pricing";
import { periodQueryFromSearchParams } from "@/lib/period";
import {
  authErrorResponse,
  requireRole,
  requireStoreAccess,
  requireUser,
  requireWorkspaceStore,
} from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 300;

const PRODUCT_ID = /^gid:\/\/shopify\/Product\/\d+$/;

export async function GET(request: Request) {
  try {
    const user = await requireUser();
    const params = new URL(request.url).searchParams;
    const storeId = params.get("store");
    if (!storeId) return NextResponse.json({ error: "Loja em falta." }, { status: 400 });
    await requireWorkspaceStore(user, storeId, { activeOnly: true });
    const p = new URLSearchParams(periodQueryFromSearchParams(params));
    const period = { period: p.get("period"), from: p.get("from"), to: p.get("to"), dates: p.get("dates") };
    const product = params.get("product");
    if (product) {
      if (!PRODUCT_ID.test(product)) return NextResponse.json({ error: "Produto inválido." }, { status: 400 });
      const cell = await loadPricingProduct(user, storeId, product, period);
      return cell
        ? NextResponse.json(cell, { headers: { "Cache-Control": "private, no-store" } })
        : NextResponse.json({ error: "O produto já não existe na loja." }, { status: 404 });
    }
    const [table, changes] = await Promise.all([loadPricingTable(user, storeId, period), listPriceChanges(user)]);
    if (!table) return NextResponse.json({ error: "Esta loja não está ligada à Shopify." }, { status: 404 });
    return NextResponse.json(
      { ...table, changes, canEdit: user.role === "owner" || user.role === "admin" },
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
        productId: z.string().regex(PRODUCT_ID),
        price: z.number().min(4.95).max(2000).multipleOf(0.01),
        expected: z.number().min(0),
      }),
    )
    .min(1)
    .max(10),
});

/** Altera preços nas lojas. Só depois de confirmado na página, por quem manda na conta. */
export async function POST(request: Request) {
  try {
    const user = await requireUser();
    requireRole(user, ["owner", "admin"]);
    const parsed = bodySchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return NextResponse.json({ error: "Dados inválidos." }, { status: 400 });
    for (const c of parsed.data.changes) requireStoreAccess(user, c.storeId);
    return NextResponse.json({ results: await applyPriceChanges(user, parsed.data.changes) });
  } catch (e) {
    return authErrorResponse(e);
  }
}
