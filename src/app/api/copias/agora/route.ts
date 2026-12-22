import { NextResponse, after } from "next/server";
import { claimBackup, requireBackupOwner, runClaimedBackup } from "@/lib/db-backup/service";
import { authErrorResponse } from "@/lib/require-auth";

export const dynamic = "force-dynamic";
export const maxDuration = 800;

/** Faz uma cópia já. Responde logo e continua sozinha, mesmo que o telemóvel se desligue. */
export async function POST() {
  try {
    await requireBackupOwner();
    const claimed = await claimBackup();
    if (!claimed) return NextResponse.json({ error: "Já está uma cópia a correr, ou as cópias ainda não estão ligadas." }, { status: 409 });
    after(() => runClaimedBackup(claimed).catch(() => undefined));
    return NextResponse.json({ ok: true }, { status: 202 });
  } catch (e) {
    return authErrorResponse(e);
  }
}
