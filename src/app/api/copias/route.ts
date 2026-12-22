import { NextResponse } from "next/server";
import { loadBackupStatus, requireBackupOwner } from "@/lib/db-backup/service";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await requireBackupOwner();
    return NextResponse.json(await loadBackupStatus(), { headers: { "Cache-Control": "no-store" } });
  } catch (e) {
    return authErrorResponse(e);
  }
}
