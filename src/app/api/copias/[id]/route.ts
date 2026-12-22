import { NextResponse } from "next/server";
import { isBackupId } from "@/lib/db-backup/policy";
import { readManifest, requireBackupOwner } from "@/lib/db-backup/service";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

export async function GET(_request: Request, ctx: { params: Promise<{ id: string }> }) {
  try {
    await requireBackupOwner();
    const { id } = await ctx.params;
    const manifest = isBackupId(id) ? await readManifest(id) : null;
    if (!manifest) return NextResponse.json({ error: "Esta cópia já não existe." }, { status: 404 });
    return NextResponse.json(manifest, { headers: { "Cache-Control": "private, no-store" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}
